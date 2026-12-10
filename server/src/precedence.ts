// Operator precedence. The parser reads an infix expression as a flat list of operands and operators (basicExpression);
// as the levels of the operators depend on the definitions in scope and on the imported units, they are resolved after
// parsing, here, as the compiler does (src/Language.ml):
//   - the table starts with the built-in operators, then those of Std and of the explicit imports, in their order
//     (the implicit imports of "lazy" and "syntax" add no operators);
//   - the definitions of a scope change it in their order, for what follows them in the scope; an infix definition is
//     in scope in its own body; any scope expression (a body, a branch, a bracketed expression, ...) keeps its changes;
//   - the table after the definitions of the top level gives the operators which the unit exports.
// Each basicExpression with operators becomes a tree: its children are { infixExpression: [root] }, and an
// infixExpression has the children { left: [operand], Operator: [token], right: [operand] }, where an operand is a
// postfixExpression or an infixExpression. A list which error recovery left incomplete stays flat.
// The pass reports the errors of the compiler about infix expressions and definitions (a chain of non-associative
// operators, a left side of ":=" which is not a reference, an operator not in scope, the rules of infix definitions),
// and warns about the texts which the compiler reads in one way or another depending on the context.
import { CstChildrenDictionary, CstNode, CstNodeLocation, IToken } from 'chevrotain';
import { Diagnostic, DiagnosticSeverity, Range } from 'vscode-languageserver';
import type {
	BasicExpressionCstChildren, ElsePartCstNode, ExpressionCstNode, PostfixExpressionCstNode, PrimaryCstNode, ScopeExpressionCstNode
} from './lama_cst';
import { ExportedOperator, InfixTable, Assoc, Position, STD_OPERATORS, PREDEFINED } from './infix';
import Tokens from './lexer';

export interface InfixExpressionCstNode extends CstNode {
	name: 'infixExpression';
	children: InfixExpressionCstChildren;
}

export type InfixOperandCstNode = PostfixExpressionCstNode | InfixExpressionCstNode;

export type InfixExpressionCstChildren = {
	left: InfixOperandCstNode[];
	Operator: IToken[];
	right: InfixOperandCstNode[];
};

// The children of a basicExpression after resolve: a single operand, a tree, or the flat list that error recovery left
export type ResolvedBasicExpressionCstChildren = Partial<BasicExpressionCstChildren> & {
	infixExpression?: InfixExpressionCstNode[];
};

// The operators which an imported unit exports, or undefined if the unit is not found
export type UnitOperators = (unit: string) => ExportedOperator[] | undefined;

function isCstNode(element: CstNode | IToken): element is CstNode {
	return 'children' in element;
}

function inText(token: IToken | undefined): token is IToken {
	return token !== undefined && !token.isInsertedInRecovery && !isNaN(token.startOffset);
}

// The units which a unit imports explicitly, in their order
export function explicitImports(root: CstNode): string[] {
	return (root.children.UIdentifier as IToken[] | undefined)?.filter(inText).map(token => token.image) ?? [];
}

// The table of the top level of a unit before its definitions: the built-in operators, then those of Std and of the
// imports. A unit which is not found adds nothing (its import is reported elsewhere); without the interface file of
// Std, its operators are taken from STD_OPERATORS
export function importTable(root: CstNode, operators: UnitOperators): InfixTable {
	let table = InfixTable.builtin();
	for (const unit of ['Std', ...explicitImports(root)]) {
		table = table.import(operators(unit) ?? (unit === 'Std' ? STD_OPERATORS : []));
	}
	return table;
}

const ASSOC: Record<string, Assoc> = { InfixL: 'left', InfixR: 'right', Infix: 'none' };

interface InfixDefinitionParts {
	op: IToken;
	relativeTo: IToken;
	position: Position;
	assoc: Assoc;
	isPublic: boolean;
}

function infixDefinitionParts(node: CstNode): InfixDefinitionParts | undefined {
	const [op, relativeTo] = (node.children.Operator ?? []) as IToken[];
	const infixity = (node.children.Infixity as IToken[] | undefined)?.[0];
	const level = (node.children.InfixLevel as IToken[] | undefined)?.[0];
	if (!inText(op) || !inText(relativeTo) || !inText(infixity) || !inText(level)) {
		return undefined; // error recovery left the definition incomplete
	}
	return {
		op, relativeTo,
		position: level.image as Position,
		assoc: ASSOC[infixity.tokenType.name] ?? 'none',
		isPublic: node.children.Public !== undefined
	};
}

// The table after an infix definition; an operator relative to one which is not in the table is put above all others
function define(table: InfixTable, parts: InfixDefinitionParts): InfixTable {
	return table.define(parts.position, parts.relativeTo.image, parts.op.image, parts.assoc, parts.isPublic ? 'public' : 'local')
		?? table.withUnknown(parts.op.image);
}

// The operators which a unit exports: those of its interface file, as the compiler would write it
export function unitExports(root: CstNode, operators: UnitOperators): ExportedOperator[] {
	let table = importTable(root, operators);
	const scope = (root.children.scopeExpression as CstNode[] | undefined)?.[0];
	for (const definition of (scope?.children.definition ?? []) as CstNode[]) {
		const infixDefinition = (definition.children.infixDefinition as CstNode[] | undefined)?.[0];
		const parts = infixDefinition && infixDefinitionParts(infixDefinition);
		if (parts) {
			table = define(table, parts);
		}
	}
	return table.exports();
}

export interface InfixResult {
	// what the unit exports (see unitExports)
	exports: ExportedOperator[];
	diagnostics: Diagnostic[];
}

// An operator which is not in the table where it is used. When it is not defined anywhere, "Cannot find name" is
// reported for it already (server.ts)
export const UNKNOWN_OPERATOR = 'unknown-operator';

// Resolves the infix expressions of a parsed unit in place, and returns what it exports and the diagnostics
export function resolveInfixes(root: CstNode, operators: UnitOperators): InfixResult {
	const resolver = new Resolver(importTable(root, operators));
	const scope = (root.children.scopeExpression as CstNode[] | undefined)?.[0];
	if (scope) {
		resolver.scope(scope, true);
	}
	return { exports: resolver.topTable.exports(), diagnostics: resolver.diagnostics };
}

function range(start: IToken | CstNode, end: IToken | CstNode = start): Range {
	const s = isCstNode(start) ? start.location! : start;
	const e = isCstNode(end) ? end.location! : end;
	return Range.create(s.startLine! - 1, s.startColumn! - 1, e.endLine! - 1, e.endColumn!);
}

class Resolver {
	topTable: InfixTable;
	readonly diagnostics: Diagnostic[] = [];

	private report(severity: DiagnosticSeverity, at: Range, message: string, data?: string): void {
		this.diagnostics.push({ severity, range: at, message, source: 'lama-lsp', ...(data === undefined ? {} : { data }) });
	}

	private error(at: IToken | CstNode, message: string, data?: string): void {
		this.report(DiagnosticSeverity.Error, range(at), message, data);
	}

	private warning(at: IToken | CstNode, message: string): void {
		this.report(DiagnosticSeverity.Warning, range(at), message);
	}

	constructor(private table: InfixTable) {
		this.topTable = table;
	}

	node(node: CstNode): void {
		switch (node.name) {
			case 'scopeExpression':
				this.scope(node, false);
				break;
			case 'infixDefinition':
				this.infixDefinition(node);
				break;
			case 'basicExpression':
				this.children(node);
				this.basicExpression(node);
				break;
			default:
				this.children(node);
		}
	}

	private children(node: CstNode): void {
		for (const key in node.children) {
			for (const element of node.children[key]) {
				if (isCstNode(element)) {
					this.node(element);
				}
			}
		}
	}

	// The definitions change the table for what follows them; the changes are local to the scope
	scope(node: CstNode, top: boolean): void {
		const saved = this.table;
		for (const definition of (node.children.definition ?? []) as CstNode[]) {
			this.node(definition);
		}
		if (top) {
			this.topTable = this.table;
		}
		for (const expression of (node.children.expression ?? []) as CstNode[]) {
			this.node(expression);
		}
		this.table = saved;
	}

	// The operator is in scope in the body of its definition. The errors are those of the compiler (Definition and
	// Infix in Language.ml)
	private infixDefinition(node: CstNode): void {
		const parts = infixDefinitionParts(node);
		if (parts) {
			const { op, relativeTo, position, assoc, isPublic } = parts;
			const errors = this.diagnostics.length;
			if (op.image === ':=') {
				this.error(op, 'the assignment operator ":=" can not be redefined');
			}
			if (position === 'at' && relativeTo.image === ':=') {
				this.error(op, 'an infix operator can not be defined at the level of ":="');
			}
			if (position === 'at' && assoc !== 'none') {
				this.error(op, `associativity for infix "${op.image}" can not be specified (it is inherited from that for "${relativeTo.image}")`);
			}
			if (isPublic && PREDEFINED.has(op.image)) {
				this.error(op, `redefinition of standard infix operator "${op.image}" can not be exported`);
			}
			const args = (node.children.functionArguments as CstNode[] | undefined)?.[0];
			if (args && (args.children.pattern?.length ?? 0) !== 2) {
				this.error(op, 'infix operator should accept two arguments');
			}
			if (!this.table.has(relativeTo.image)) {
				this.error(relativeTo, `infix "${relativeTo.image}" not found in the scope`);
			}
			this.table = define(this.table, parts);
			if (this.diagnostics.length === errors && this.table.count(op.image) > 1) {
				this.warning(op, `"${op.image}" is at two levels now, as it keeps the level it had: the compiler reads its uses `
					+ 'at either of them, depending on the context');
			}
		}
		this.children(node);
	}

	private basicExpression(node: CstNode): void {
		const operands = (node.children.postfixExpression ?? []) as PostfixExpressionCstNode[];
		const operators = (node.children.Operator ?? []) as IToken[];
		if (!wellFormed(operands, operators)) {
			return;
		}
		this.checkLazy(operands, operators);
		if (operators.length === 0) {
			return;
		}
		for (let i = 0; i < operators.length; i++) {
			operators[i] = this.readOperator(operators[i], operands[i + 1]);
		}
		(node as { children: CstChildrenDictionary }).children = { infixExpression: [this.tree(operands, operators)] };
	}

	// The compiler parses the operand of "lazy" and "eta" as an infix expression, and takes the postfixes and the
	// operators which follow it into the operand or not, depending on the context
	private checkLazy(operands: PostfixExpressionCstNode[], operators: IToken[]): void {
		operands.forEach((operand, i) => {
			const primary = operand.children.primary?.[0];
			const lazy = primary?.children.lazyExpression?.[0] ?? primary?.children.etaExpression?.[0];
			if (lazy !== undefined && (operand.children.postfix !== undefined || i < operators.length)) {
				const keyword = lazy.name === 'lazyExpression' ? 'lazy' : 'eta';
				this.warning(lazy, `the compiler may take what follows "${keyword} x" into its operand, or not, depending on the `
					+ `context: write "(${keyword} x) ..." or "${keyword} (x ...)"`);
			}
		});
	}

	// An operator followed by a "-": the compiler matches the operators it knows, and the rest of the characters
	// starts the next operand, which can only be a unary minus. So "a +- b" is "a + -b", unless "+-" is an operator,
	// and "a<+>-b" is "a <+>- b" if "<+>-" is an operator and "<+>" is not (the lexer reads it as "<+>" and "-b").
	// When both readings are operators the compiler's choice depends on the context; the lexer's reading is kept
	private readOperator(operator: IToken, operand: PostfixExpressionCstNode): IToken {
		const minus = operand.children.Minus?.[0];
		if (minus !== undefined && operator.endOffset! + 1 === minus.startOffset) {
			const longer = operator.image + '-';
			if (this.table.has(operator.image) && this.table.has(longer)) {
				this.warning(operator, `"${operator.image}-" is also an operator: the compiler reads "${longer}" or "${operator.image}" `
					+ 'followed by a unary minus, depending on the context');
			}
			if (!this.table.has(operator.image) && this.table.has(longer)) {
				delete operand.children.Minus;
				setStart(operand, operand.children.primary[0]);
				return { ...operator, image: longer, endOffset: minus.endOffset, endLine: minus.endLine, endColumn: minus.endColumn };
			}
		} else if (minus === undefined && operator.image.length > 1 && operator.image.endsWith('-')) {
			const shorter = operator.image.slice(0, -1);
			if (this.table.has(operator.image) && this.table.has(shorter)) {
				this.warning(operator, `"${operator.image}" is also "${shorter}" followed by a unary minus: the compiler reads it `
					+ 'in one way or the other, depending on the context');
			}
			if (!this.table.has(operator.image) && this.table.has(shorter)) {
				const split: IToken = {
					...operator, tokenType: Tokens.Minus, tokenTypeIdx: Tokens.Minus.tokenTypeIdx!, image: '-',
					startOffset: operator.endOffset!, startLine: operator.endLine, startColumn: operator.endColumn
				};
				operand.children.Minus = [split];
				setStart(operand, split);
				return { ...operator, image: shorter, endOffset: operator.endOffset! - 1, endColumn: operator.endColumn! - 1 };
			}
		}
		return operator;
	}

	// Precedence climbing: an operator of a left-associative or non-associative level takes as its right operand the
	// operators of the levels above its own, one of a right-associative level those of its own level too. An operator
	// which is not in the table is put above all levels. Two operators of a non-associative level in a row are an error
	// (the compiler fails to parse the second one), and so is a left side of ":=" which is not a reference
	private tree(operands: PostfixExpressionCstNode[], operators: IToken[]): InfixOperandCstNode {
		const top = this.table.levels.length;
		for (const operator of operators) {
			if (!this.table.has(operator.image)) {
				this.error(operator, `infix "${operator.image}" not found in the scope`, UNKNOWN_OPERATOR);
			}
		}
		const levelOf = (operator: IToken): [number, Assoc] => {
			const level = this.table.level(operator.image);
			return level < 0 ? [top, 'left'] : [level, this.table.levels[level].assoc];
		};
		let next = 0;
		const climb = (min: number): InfixOperandCstNode => {
			let left: InfixOperandCstNode = operands[next];
			while (next < operators.length) {
				const operator = operators[next];
				const [level, assoc] = levelOf(operator);
				if (level < min) {
					break;
				}
				next++;
				const right = climb(assoc === 'right' ? level : level + 1);
				if (operator.image === ':=' && !isReference(left) && !isLazy(left)) {
					this.error(left, 'the left side of ":=" is not a reference');
				}
				left = infixNode(left, operator, right);
				if (assoc === 'none' && next < operators.length && levelOf(operators[next])[0] === level) {
					this.error(operators[next], `non-associative operator "${operators[next].image}" can not follow `
						+ `"${operator.image}" without brackets`);
				}
			}
			return left;
		};
		return climb(0);
	}
}

// The reference inference of the compiler (spec, Fig. "Reference inference system"): a variable, an element, and a
// bracketed, scope, sequence, let, "if" (with "else") or "case" expression whose results are references. A minus before
// an element is not, unless it is the sign of the number the element is taken from ("-5.f[0]")
function isReference(operand: InfixOperandCstNode): boolean {
	if (operand.name === 'infixExpression') {
		return false;
	}
	const { Minus, primary, postfix } = operand.children;
	const p = primary?.[0];
	if (postfix !== undefined) {
		if (postfix[postfix.length - 1].children.postfixIndex === undefined) {
			return false;
		}
		const number = p?.children.DecimalLiteral?.[0];
		return Minus === undefined || (number !== undefined && Minus[0].endOffset! + 1 === number.startOffset);
	}
	return Minus === undefined && p !== undefined && primaryIsReference(p);
}

function primaryIsReference(primary: PrimaryCstNode): boolean {
	const c = primary.children;
	if (c.LIdentifier !== undefined) {
		return true;
	}
	if (c.scopeExpression !== undefined) {
		return scopeIsReference(c.scopeExpression[0]);
	}
	const ifExpression = c.ifExpression?.[0];
	if (ifExpression !== undefined) {
		const elsePart = ifExpression.children.elsePart?.[0];
		return scopeIsReference(ifExpression.children.scopeExpression?.[0]) && elsePart !== undefined && elseIsReference(elsePart);
	}
	const caseExpression = c.caseExpression?.[0];
	if (caseExpression !== undefined) {
		return caseExpression.children.scopeExpression?.every(scopeIsReference) ?? false;
	}
	return false;
}

function elseIsReference(elsePart: ElsePartCstNode): boolean {
	const c = elsePart.children;
	if (c.Elif !== undefined) {
		const next = c.elsePart?.[0];
		return scopeIsReference(c.scopeExpression?.[0]) && next !== undefined && elseIsReference(next);
	}
	return scopeIsReference(c.scopeExpression?.[0]);
}

function scopeIsReference(scope: ScopeExpressionCstNode | undefined): boolean {
	const expression = scope?.children.expression?.[0];
	return expression !== undefined && expressionIsReference(expression);
}

function expressionIsReference(expression: ExpressionCstNode): boolean {
	const c = expression.children;
	if (c.letInExpression !== undefined) {
		const body = c.letInExpression[0].children.expression?.[1];
		return body !== undefined && expressionIsReference(body);
	}
	if (c.expression !== undefined) {
		return expressionIsReference(c.expression[0]);
	}
	const basic = c.basicExpression?.[0]?.children as ResolvedBasicExpressionCstChildren | undefined;
	const operand = basic?.postfixExpression?.[0];
	return basic?.infixExpression === undefined && basic?.Operator === undefined && operand !== undefined && isReference(operand);
}

// "lazy x := e" is "lazy (x := e)" for the compiler, which never reads it as an assignment to "lazy x" (warned about
// in checkLazy)
function isLazy(operand: InfixOperandCstNode): boolean {
	if (operand.name !== 'postfixExpression' || operand.children.postfix !== undefined) {
		return false;
	}
	const primary = operand.children.primary?.[0];
	return primary?.children.lazyExpression !== undefined || primary?.children.etaExpression !== undefined;
}

// The operands and the operators alternate, all of them in the text
function wellFormed(operands: PostfixExpressionCstNode[], operators: IToken[]): boolean {
	if (operands.length !== operators.length + 1 || operands.some(operand => operand.recoveredNode || operand.location === undefined)) {
		return false;
	}
	for (let i = 0; i < operators.length; i++) {
		const operator = operators[i];
		if (!inText(operator)
			|| !(operands[i].location!.endOffset! < operator.startOffset)
			|| !(operator.endOffset! < operands[i + 1].location!.startOffset)) {
			return false;
		}
	}
	return true;
}

function setStart(node: CstNode, token: IToken | CstNode): void {
	const start = isCstNode(token) ? token.location! : { startOffset: token.startOffset, startLine: token.startLine, startColumn: token.startColumn };
	(node as { location: CstNodeLocation }).location =
		{ ...node.location!, startOffset: start.startOffset, startLine: start.startLine, startColumn: start.startColumn };
}

function infixNode(left: InfixOperandCstNode, operator: IToken, right: InfixOperandCstNode): InfixExpressionCstNode {
	return {
		name: 'infixExpression',
		children: { left: [left], Operator: [operator], right: [right] },
		location: {
			startOffset: left.location!.startOffset, startLine: left.location!.startLine, startColumn: left.location!.startColumn,
			endOffset: right.location!.endOffset, endLine: right.location!.endLine, endColumn: right.location!.endColumn
		}
	};
}

// The operands and the operators of a basicExpression in their order, whether it is resolved or not
export function flattenInfix(ctx: ResolvedBasicExpressionCstChildren): { operands: PostfixExpressionCstNode[], operators: IToken[] } {
	const operands: PostfixExpressionCstNode[] = [];
	const operators: IToken[] = [];
	const walk = (node: InfixOperandCstNode) => {
		if (node.name === 'infixExpression') {
			walk(node.children.left[0]);
			operators.push(node.children.Operator[0]);
			walk(node.children.right[0]);
		} else {
			operands.push(node);
		}
	};
	if (ctx.infixExpression) {
		walk(ctx.infixExpression[0]);
		return { operands, operators };
	}
	return { operands: ctx.postfixExpression ?? [], operators: ctx.Operator ?? [] };
}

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
import { CstChildrenDictionary, CstNode, CstNodeLocation, IToken } from 'chevrotain';
import type { BasicExpressionCstChildren, PostfixExpressionCstNode } from './lama_cst';
import { ExportedOperator, InfixTable, Assoc, Position, STD_OPERATORS } from './infix';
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
}

// Resolves the infix expressions of a parsed unit in place, and returns what it exports
export function resolveInfixes(root: CstNode, operators: UnitOperators): InfixResult {
	const resolver = new Resolver(importTable(root, operators));
	const scope = (root.children.scopeExpression as CstNode[] | undefined)?.[0];
	if (scope) {
		resolver.scope(scope, true);
	}
	return { exports: resolver.topTable.exports() };
}

class Resolver {
	topTable: InfixTable;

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

	// The operator is in scope in the body of its definition
	private infixDefinition(node: CstNode): void {
		const parts = infixDefinitionParts(node);
		if (parts) {
			this.table = define(this.table, parts);
		}
		this.children(node);
	}

	private basicExpression(node: CstNode): void {
		const operands = (node.children.postfixExpression ?? []) as PostfixExpressionCstNode[];
		const operators = (node.children.Operator ?? []) as IToken[];
		if (operators.length === 0 || !wellFormed(operands, operators)) {
			return;
		}
		for (let i = 0; i < operators.length; i++) {
			operators[i] = this.readOperator(operators[i], operands[i + 1]);
		}
		(node as { children: CstChildrenDictionary }).children = { infixExpression: [this.tree(operands, operators)] };
	}

	// An operator followed by a "-": the compiler matches the operators it knows, and the rest of the characters
	// starts the next operand, which can only be a unary minus. So "a +- b" is "a + -b", unless "+-" is an operator,
	// and "a<+>-b" is "a <+>- b" if "<+>-" is an operator and "<+>" is not (the lexer reads it as "<+>" and "-b").
	// When both readings are operators the compiler's choice depends on the context; the lexer's reading is kept
	private readOperator(operator: IToken, operand: PostfixExpressionCstNode): IToken {
		const minus = operand.children.Minus?.[0];
		if (minus !== undefined && operator.endOffset! + 1 === minus.startOffset) {
			const longer = operator.image + '-';
			if (!this.table.has(operator.image) && this.table.has(longer)) {
				delete operand.children.Minus;
				setStart(operand, operand.children.primary[0]);
				return { ...operator, image: longer, endOffset: minus.endOffset, endLine: minus.endLine, endColumn: minus.endColumn };
			}
		} else if (minus === undefined && operator.image.length > 1 && operator.image.endsWith('-')) {
			const shorter = operator.image.slice(0, -1);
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
	// which is not in the table is put above all levels
	private tree(operands: PostfixExpressionCstNode[], operators: IToken[]): InfixOperandCstNode {
		const top = this.table.levels.length;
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
				left = infixNode(left, operator, right);
			}
			return left;
		};
		return climb(0);
	}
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

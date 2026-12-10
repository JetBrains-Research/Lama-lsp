import { Location, Position, Range } from 'vscode-languageserver';
import { LamaParser } from './parser';
import { AsPatternCstChildren, FunctionDefinitionCstChildren, InfixDefinitionCstChildren, PostfixCstChildren, PrimaryCstChildren, SyntaxPrimaryCstChildren, VariableDefinitionItemCstChildren } from './lama_cst';
import { DocumentUri } from 'vscode-languageserver-textdocument';
import { findPublicScope, findScopeInFile } from './go-to-definition';
import type { InfixExpressionCstChildren, ResolvedBasicExpressionCstChildren } from './precedence';

const parser = new LamaParser();
const LamaVisitorWithDefaults = parser.getBaseCstVisitorConstructorWithDefaults();

export class ReferenceVisitor extends LamaVisitorWithDefaults {
	
	constructor(
		public documentUri: DocumentUri
	) {
		super();
		this.validateVisitor();
	}

	visit(node: any, param?: any) {
		if(node === undefined) {
			return;
		}
		else if(Array.isArray(node)) {
			node.forEach((element: any) => {
				super.visit(element, param);
			});
		}
		else {
			super.visit(node, param);
		}
	}
	
	protected registerReference(tokens: any[] | undefined) {
		if(tokens) {
			for(let i = 0; i < tokens.length; i++) {
				const token = tokens[i];
				if(token.isInsertedInRecovery) {
					continue; // a token which error recovery inserted is not in the text
				}
				const range = Range.create(
					Position.create(token.startLine - 1, token.startColumn - 1),
					Position.create(token.endLine - 1, token.endColumn)
				);
				const location = Location.create(this.documentUri, range);
				const scope = findScopeInFile(token);
				scope?.addReference(token.image, location);
			}
		}
	}
	
	protected checkArgErrors(tokens: any[] | undefined) {
		if(tokens) {
			for(let i = 0; i < tokens.length; i++) {
				const token = tokens[i];
				if(token.isInsertedInRecovery) {
					continue; // a token which error recovery inserted is not in the text
				}
				const range = Range.create(
					Position.create(token.startLine - 1, token.startColumn - 1),
					Position.create(token.endLine - 1, token.endColumn)
				);
				const scope = findScopeInFile(token);
				if(scope) {
					const pScope = findPublicScope(token);
					if(token.nArgs !== undefined) {
						if(scope.has(token.image)) {
							const def_nArgs = scope.getNArgs(token.image);
							if(def_nArgs !== undefined && token.nArgs !== def_nArgs) {
								pScope.addArgError(range, token.nArgs, def_nArgs);
							}
						} else {
								scope.addArgResolve(token.image, range, token.nArgs);
						}
					} 
				}
			}
		}
	}

	functionDefinition(ctx: FunctionDefinitionCstChildren) { 
		this.registerReference(ctx.LIdentifier);
		this.visit(ctx.functionArguments);
		this.visit(ctx.functionBody);
	}
	
	infixDefinition(ctx: InfixDefinitionCstChildren) {    
		this.registerReference(ctx.Operator);
		this.visit(ctx.functionArguments);
		this.visit(ctx.functionBody);
	}

	variableDefinitionItem(ctx: VariableDefinitionItemCstChildren) {
		this.registerReference(ctx.LIdentifier);
		this.visit(ctx.basicExpression);
	}

	basicExpression(ctx: ResolvedBasicExpressionCstChildren) {
		this.registerReference(ctx.Operator);
		this.visit(ctx.postfixExpression);
		this.visit(ctx.infixExpression);
	}

	infixExpression(ctx: InfixExpressionCstChildren) {
		this.visit(ctx.left);
		this.registerReference(ctx.Operator);
		this.visit(ctx.right);
	}

	primary(ctx: PrimaryCstChildren){   
		this.registerReference(ctx.LIdentifier);
		this.checkArgErrors(ctx.LIdentifier);
		this.registerReference(ctx.Operator);
		this.visit(ctx.functionArguments);
		this.visit(ctx.functionBody);
		this.visit(ctx.listExpressionBody);
		this.visit(ctx.scopeExpression);
		this.visit(ctx.arrayExpression);
		this.visit(ctx.symbolExpression);
		this.visit(ctx.ifExpression);
		this.visit(ctx.whileDoExpression);
		this.visit(ctx.doWhileExpression);
		this.visit(ctx.forExpression);
		this.visit(ctx.caseExpression);
		this.visit(ctx.lazyExpression);
		this.visit(ctx.etaExpression);
		this.visit(ctx.syntaxExpression);
	}

	syntaxPrimary(ctx: SyntaxPrimaryCstChildren) {
		this.registerReference(ctx.LIdentifier);
		this.visit(ctx.syntaxArguments);
		this.visit(ctx.expression);
		this.visit(ctx.syntaxSeq);
	}
	
	postfix(ctx: PostfixCstChildren) {
		this.registerReference(ctx.LIdentifier);
		this.visit(ctx.postfixCall);
		this.visit(ctx.postfixIndex);
	}

	asPattern(ctx: AsPatternCstChildren) {
		this.registerReference(ctx.LIdentifier);
		this.visit(ctx.pattern);
	}
}
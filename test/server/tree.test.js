// The server's analysis (setSymbolTable) on the trees of infix expressions: the names and operators of nested
// subexpressions get their scope, so that definition, references and hover find them
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const out = path.join(__dirname, '../../server/out');
const { SymbolTables } = require(path.join(out, 'SymbolTable.js'));
const { setSymbolTable, computeToken, findDefScope } = require(path.join(out, 'go-to-definition.js'));

const TEXT = [
	'infixl <+++> before + (x, y) {x + y + y}',
	'var aa = 1, bb = 2;',
	'fun ff (x) {x}',
	'write (aa <+++> ff (bb) * aa ++ bb);',
	'write (-aa.ff <+++> bb := bb)',
].join('\n');
const FILE = path.join(__dirname, 'Tree.lama');

function analyse() {
	const tables = new SymbolTables();
	setSymbolTable(tables, FILE, TEXT);
	return tables;
}

// the token at the n-th occurrence of name in TEXT (inside it: the server takes the previous token at its first
// character)
function tokenOf(tables, name, n) {
	let offset = -1;
	for (let i = 0; i <= n; i++) {
		offset = TEXT.indexOf(name, offset + 1);
	}
	return computeToken(tables.getPT(FILE), offset + 1);
}

test('the infix expressions are trees', () => {
	const tables = analyse();
	const expression = tables.getPT(FILE).children.scopeExpression[0].children.expression[0].children.basicExpression[0];
	assert.strictEqual(expression.children.infixExpression, undefined, 'write (...) is a call, not an infix expression');
	const argument = expression.children.postfixExpression[0].children.postfix[0].children.postfixCall[0]
		.children.expression[0].children.basicExpression[0].children.infixExpression[0];
	// aa <+++> ((ff (bb) * aa) ++ bb)
	assert.strictEqual(argument.children.Operator[0].image, '<+++>');
	assert.strictEqual(argument.children.right[0].children.Operator[0].image, '++');
	assert.strictEqual(argument.children.right[0].children.left[0].children.Operator[0].image, '*');
});

test('definition and references of names in subexpressions', () => {
	const tables = analyse();
	for (const [name, n, references] of [['aa', 1, 4], ['bb', 2, 5], ['ff', 1, 3], ['<+++>', 1, 3]]) {
		const token = tokenOf(tables, name, n);
		assert.strictEqual(token?.image, name);
		const scope = findDefScope(name, FILE, tables, token.scope);
		assert.ok(scope, `the definition of ${name}`);
		assert.strictEqual(scope.getReferences(name).length, references, `the references of ${name}`);
	}
});

test('the diagnostics of the tree are kept for the server', () => {
	const tables = analyse();
	assert.deepStrictEqual(tables.getInfixDiagnostics(FILE).map(d => d.message), ['the left side of ":=" is not a reference']);
});

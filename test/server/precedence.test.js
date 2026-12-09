// The trees of infix expressions: each fixture of test/fixtures/precedence must render, fully bracketed, as its
// .expected file. The expectations were checked with the compiler: it parses each fixture and its rendering into the
// same AST (see test/README.md).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parse, render, unitsIn } = require('./render');
const { unitExports } = require('../../server/out/precedence.js');
const { LamaParser } = require('../../server/out/parser.js');

const fixtures = path.join(__dirname, '../fixtures/precedence');
const lib = path.join(__dirname, '../fixtures/lib');

for (const file of fs.readdirSync(fixtures).filter(f => f.endsWith('.lama'))) {
	test(`the trees of ${file}`, () => {
		const text = fs.readFileSync(path.join(fixtures, file), 'latin1');
		const { root, lexErrors, parseErrors, result } = parse(text, [fixtures, lib]);
		assert.deepStrictEqual([...lexErrors, ...parseErrors].map(e => e.message), []);
		assert.deepStrictEqual(result.diagnostics.map(d => d.message), []);
		const rendered = render(text, root);
		assert.strictEqual(rendered.flat, 0, 'every list of operands and operators is a tree');
		assert.strictEqual(rendered.text, fs.readFileSync(path.join(fixtures, file.replace(/\.lama$/, '.expected')), 'latin1'));
	});
}

// [expression, the server's reading]; each was checked with the compiler, as an argument of "write"
const CASES = [
	['a + b * c', '(a + (b * c))'],
	['a * b + c', '((a * b) + c)'],
	['a - b - c', '((a - b) - c)'],
	['a - b + c * d / a % b', '((a - b) + (((c * d) / a) % b))'],
	['x := s[0] := a', '(x := (s[0] := a))'],
	['a : b : c', '(a : (b : c))'],
	['a !! b && c', '(a !! (b && c))'],
	['a && b !! c && d', '((a && b) !! (c && d))'],
	['a == b + c', '(a == (b + c))'],
	['a < b && c >= d', '((a < b) && (c >= d))'],
	['a = b !! c != d', '((a = b) !! (c != d))'],
	['-a + b', '(-a + b)'],
	['a * -b', '(a * -b)'],
	['a+-b', '(a + -b)'],
	['a +- b', '(a + - b)'],
	['x:=-a', '(x := -a)'],
	['-s[0] * b', '(-s[0] * b)'],
	['a <+> b + c', '(a <+> (b + c))'],
	['a + b <+> c', '((a + b) <+> c)'],
	['a <+> b <+> c', '((a <+> b) <+> c)'],
	['a <:> b : c', '((a <:> b) : c)'],
	['a : b <:> c', '(a : (b <:> c))'],
	['a <:> b <:> c', '(a <:> (b <:> c))'],
	['a === b + c', '(a === (b + c))'],
	['a ++ b + c', '((a ++ b) + c)'],
	['a + b ++ c', '((a + b) ++ c)'],
	['s[a + b] := c * d', '(s[(a + b)] := (c * d))'],
	['f (a + b) * c', '(f ((a + b)) * c)'],
	['(a + b) * c', '(((a + b)) * c)'],
	['(lazy a) + b', '(((lazy a)) + b)'],
	['lazy (a + b)', '(lazy ((a + b)))'],
];

const HEAD = 'var a = 1, b = 2, c = 3, d = 4, x, s = [1, 2], f = fun (p) {p};\n'
	+ 'infixl <+> before + (p, q) {p}\n'
	+ 'infixr <:> after : (p, q) {p}\n'
	+ 'infix === at == (p, q) {p}\n';

const normalize = s => s.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();

for (const [expression, expected] of CASES) {
	test(`${expression} is ${expected}`, () => {
		const text = `${HEAD}write (${expression})\n`;
		const { root, parseErrors, result } = parse(text, []);
		assert.deepStrictEqual(parseErrors.map(e => e.message), []);
		assert.deepStrictEqual(result.diagnostics.map(d => d.message), []);
		const line = render(text, root).text.split('\n')[4];
		assert.strictEqual(normalize(line.slice('write ('.length, -1)), expected);
	});
}

// What the compiler writes to the interface file of TrickyOps.lama (lamac -b)
test('the operators which a unit exports are those of its interface file', () => {
	const source = path.join(fixtures, 'TrickyOps.lama');
	const exports = unitExports(new LamaParser().parse(fs.readFileSync(source, 'latin1')), unitsIn([fixtures, lib]));
	const line = e => `${{ left: 'L', right: 'R', none: 'N' }[e.assoc]},"${e.op}",`
		+ `${{ at: 'T', before: 'B', after: 'A' }[e.position]},"${e.relativeTo}";`;
	assert.deepStrictEqual(exports.map(line), [
		'R,":::",A,":=";',
		'L,"<|>",A,"&&";',
		'L,"<||>",T,"<|>";',
		'L,"><>",A,"<||>";',
		'L,"====",T,"+";',
		'R,"***",A,"====";',
	]);
});

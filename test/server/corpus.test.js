// The corpus (test/corpus, the samples in test/ and the fixtures) parses without errors, every infix expression is
// made a tree, and the programs of test/corpus, which the compiler accepts, get no error about infix expressions
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parse, render } = require('./render');

const root = path.join(__dirname, '..');
const lib = path.join(root, 'fixtures/lib');
const dirs = ['corpus', '.', 'fixtures/precedence', 'fixtures/diagnostics'];

for (const dir of dirs) {
	for (const file of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.lama'))) {
		test(`${path.join(dir, file)} parses`, () => {
			const text = fs.readFileSync(path.join(root, dir, file), 'latin1');
			const { root: tree, lexErrors, parseErrors, result } = parse(text, [path.join(root, dir), lib]);
			assert.deepStrictEqual([...lexErrors, ...parseErrors].map(e => e.message), []);
			assert.strictEqual(render(text, tree).flat, 0, 'every list of operands and operators is a tree');
			if (dir === 'corpus') {
				assert.deepStrictEqual(result.diagnostics.filter(d => d.severity === 1).map(d => d.message), []);
			}
		});
	}
}

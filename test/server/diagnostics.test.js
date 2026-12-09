// The diagnostics about infix expressions and definitions: each fixture of test/fixtures/diagnostics gives the verdict
// of the compiler on its first line ("-- lamac: accepted", or its error), and its .expected file the diagnostics of the
// server, one per line. A program which the compiler rejects must have an error, and one it accepts none.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { parse } = require('./render');

const fixtures = path.join(__dirname, '../fixtures/diagnostics');
const lib = path.join(__dirname, '../fixtures/lib');

function diagnostics(text) {
	const { result, lexErrors, parseErrors } = parse(text, [fixtures, lib]);
	assert.deepStrictEqual([...lexErrors, ...parseErrors].map(e => e.message), []);
	return result.diagnostics.map(d => `${d.range.start.line + 1}:${d.range.start.character + 1}-${d.range.end.line + 1}:`
		+ `${d.range.end.character + 1} ${d.severity === 1 ? 'error' : 'warning'}: ${d.message}`);
}

for (const file of fs.readdirSync(fixtures).filter(f => f.endsWith('.lama'))) {
	test(`the diagnostics of ${file}`, () => {
		const text = fs.readFileSync(path.join(fixtures, file), 'latin1');
		const verdict = /^-- lamac: (.*)/.exec(text)[1];
		const found = diagnostics(text);
		const expected = fs.readFileSync(path.join(fixtures, file.replace(/\.lama$/, '.expected')), 'latin1')
			.split('\n').filter(Boolean);
		assert.deepStrictEqual(found, expected);
		assert.strictEqual(found.some(d => / error: /.test(d)), verdict !== 'accepted', `the compiler says: ${verdict}`);
	});
}

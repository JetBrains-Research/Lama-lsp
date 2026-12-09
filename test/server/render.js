// Parses a Lama unit with the server (server/out, built by "npm run compile"), resolves its infix operators, and
// renders the text as the server reads it: each infix expression and each "lazy"/"eta" expression in brackets, and
// each operator and unary minus of an infix expression set apart by blanks. Brackets around a subexpression do not
// change how the compiler parses it, so the compiler reads the rendering of a unit as it reads the unit itself exactly
// when the server agrees with it.
'use strict';
const fs = require('fs');
const path = require('path');

const out = path.resolve(__dirname, '../../server/out');
const { LamaParser } = require(path.join(out, 'parser.js'));
const { resolveInfixes, unitExports } = require(path.join(out, 'precedence.js'));
const { interfaceOperators } = require(path.join(out, 'infix.js'));

// The operators of the units which a unit in dir imports: from a source X.lama, or else an interface file X.i, in the
// directories dirs (the unit's own first); Std from Std.i there, or else the server's default
function unitsIn(dirs, visiting = new Set()) {
	return unit => {
		for (const dir of dirs) {
			const source = path.join(dir, unit + '.lama');
			if (unit !== 'Std' && fs.existsSync(source) && !visiting.has(source)) {
				visiting.add(source);
				const exports = unitExports(new LamaParser().parse(fs.readFileSync(source, 'latin1')),
					unitsIn([path.dirname(source), ...dirs], visiting));
				visiting.delete(source);
				return exports;
			}
			const iface = path.join(dir, unit + '.i');
			if (fs.existsSync(iface)) {
				return interfaceOperators(fs.readFileSync(iface, 'latin1'));
			}
		}
		return undefined;
	};
}

function parse(text, dirs) {
	const parser = new LamaParser();
	const root = parser.parse(text);
	const result = resolveInfixes(root, unitsIn(dirs));
	return { root, result, lexErrors: parser.lexingResult.errors, parseErrors: parser.errors };
}

function isNode(x) {
	return x && typeof x === 'object' && 'children' in x;
}

// Rendering: the counts of brackets opened before an offset and closed after one, and replaced tokens
function render(text, root) {
	const opens = new Map();
	const closes = new Map();
	const replaced = new Map();
	const add = (map, key) => map.set(key, (map.get(key) || 0) + 1);
	let infixes = 0;
	let flat = 0;
	const walk = node => {
		if (node.name === 'infixExpression' || node.name === 'lazyExpression' || node.name === 'etaExpression') {
			add(opens, node.location.startOffset);
			add(closes, node.location.endOffset);
		}
		if (node.name === 'infixExpression') {
			infixes++;
			const op = node.children.Operator[0];
			replaced.set(op.startOffset, { end: op.endOffset, text: ' ' + op.image + ' ' });
			for (const side of ['left', 'right']) {
				const operand = node.children[side][0];
				const minus = operand.name === 'postfixExpression' && operand.children.Minus && operand.children.Minus[0];
				if (minus) {
					replaced.set(minus.startOffset, { end: minus.endOffset, text: ' -' });
				}
			}
		}
		if (node.name === 'basicExpression' && node.children.Operator) {
			flat++; // left flat: error recovery
		}
		for (const key in node.children) {
			for (const child of node.children[key]) {
				if (isNode(child)) {
					walk(child);
				}
			}
		}
	};
	walk(root);
	let s = '';
	for (let i = 0; i < text.length;) {
		s += '('.repeat(opens.get(i) || 0);
		const r = replaced.get(i);
		const end = r ? r.end : i;
		s += r ? r.text : text[i];
		s += ')'.repeat(closes.get(end) || 0);
		i = end + 1;
	}
	return { text: s, infixes, flat };
}

module.exports = { parse, render, unitsIn };

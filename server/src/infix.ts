// The table of infix operators, as the compiler keeps it (module Infix of src/Language.ml): an array of
// precedence levels, from the lowest (":=") to the highest ("*", "/", "%"). Each level has an associativity and a list of
// operators, the most recently added first. A table is never changed: each definition makes a new one, so that a scope
// can keep the table of its enclosing scope.

export type Assoc = 'left' | 'right' | 'none';

// predefined: a built-in operator; public: defined with "public" at the top level of the unit; local: any other, those
// of imported units included (they are not exported again)
export type OperatorKind = 'predefined' | 'public' | 'local';

export interface OperatorEntry {
	op: string;
	kind: OperatorKind;
	// the order in which the operators were added to the table (see InfixTable.level)
	stamp: number;
}

export interface Level {
	assoc: Assoc;
	ops: OperatorEntry[];
}

export type Position = 'at' | 'before' | 'after';

// An infix operator which a unit exports, as its interface file (.i) gives it: "L,"++",T,"+";" is { assoc: 'left',
// op: '++', position: 'at', relativeTo: '+' }
export interface ExportedOperator {
	assoc: Assoc;
	op: string;
	position: Position;
	relativeTo: string;
}

const BUILTIN: [Assoc, string[]][] = [
	['right', [':=']],
	['right', [':']],
	['left', ['!!']],
	['left', ['&&']],
	['none', ['=', '==', '!=', '<=', '<', '>=', '>']],
	['left', ['+', '-']],
	['left', ['*', '/', '%']],
];

export const PREDEFINED: ReadonlySet<string> = new Set(BUILTIN.flatMap(([, ops]) => ops));

// The operators which Std exports (runtime/Std.i), for when the interface file of Std can not be found
export const STD_OPERATORS: ExportedOperator[] = [{ assoc: 'left', op: '++', position: 'at', relativeTo: '+' }];

export class InfixTable {
	private constructor(readonly levels: Level[], private readonly nextStamp: number) {}

	static builtin(): InfixTable {
		let stamp = 0;
		return new InfixTable(BUILTIN.map(([assoc, ops]) => ({
			assoc, ops: ops.map(op => ({ op, kind: 'predefined' as OperatorKind, stamp: stamp++ }))
		})), stamp);
	}

	// The level where the compiler looks an operator up to define another one relative to it (find_op): the lowest
	// level which has it, or -1
	find(op: string): number {
		return this.levels.findIndex(level => level.ops.some(entry => entry.op === op));
	}

	// The level of an operator in an expression, or -1. An operator which "before" or "after" defined again, at a new
	// level, stays at its old level too, and the compiler reads its uses at either level depending on the context; here
	// the latest definition is taken
	level(op: string): number {
		let found = -1;
		let stamp = -1;
		this.levels.forEach((level, i) => {
			for (const entry of level.ops) {
				if (entry.op === op && entry.stamp > stamp) {
					found = i;
					stamp = entry.stamp;
				}
			}
		});
		return found;
	}

	// The number of levels which have the operator
	count(op: string): number {
		return this.levels.filter(level => level.ops.some(entry => entry.op === op)).length;
	}

	has(op: string): boolean {
		return this.find(op) >= 0;
	}

	// "infix op at relativeTo": the operator joins the level of relativeTo, and replaces an operator of the same name
	// there. Undefined if relativeTo is not in the table
	at(relativeTo: string, op: string, kind: OperatorKind): InfixTable | undefined {
		const i = this.find(relativeTo);
		if (i < 0) {
			return undefined;
		}
		const levels = this.levels.slice();
		levels[i] = {
			assoc: levels[i].assoc,
			ops: [{ op, kind, stamp: this.nextStamp }, ...levels[i].ops.filter(entry => entry.op !== op)]
		};
		return new InfixTable(levels, this.nextStamp + 1);
	}

	// "infix op before|after relativeTo": a new level, with the operator alone, just below or above that of relativeTo
	insert(position: 'before' | 'after', relativeTo: string, op: string, assoc: Assoc, kind: OperatorKind): InfixTable | undefined {
		const i = this.find(relativeTo);
		if (i < 0) {
			return undefined;
		}
		const levels = this.levels.slice();
		levels.splice(position === 'before' ? i : i + 1, 0, { assoc, ops: [{ op, kind, stamp: this.nextStamp }] });
		return new InfixTable(levels, this.nextStamp + 1);
	}

	define(position: Position, relativeTo: string, op: string, assoc: Assoc, kind: OperatorKind): InfixTable | undefined {
		return position === 'at' ? this.at(relativeTo, op, kind) : this.insert(position, relativeTo, op, assoc, kind);
	}

	// An operator which the table does not know, at a new level above all others; so that the uses of an operator whose
	// definition is wrong are not reported again
	withUnknown(op: string): InfixTable {
		return new InfixTable([...this.levels, { assoc: 'left', ops: [{ op, kind: 'local', stamp: this.nextStamp }] }],
			this.nextStamp + 1);
	}

	// Import the operators which a unit exports, as the compiler does with the interface file of an import (an
	// operator which is relative to one that is not in the table is left out; the compiler stops with an error)
	import(exported: ExportedOperator[]): InfixTable {
		return exported.reduce<InfixTable>(
			(table, e) => table.define(e.position, e.relativeTo, e.op, e.assoc, 'local') ?? table, this);
	}

	// The public operators, each relative to the operators which are exported too or are built-in, in the order of
	// the levels (Infix.extract_exports): what the compiler writes to the interface file of the unit
	exports(): ExportedOperator[] {
		const result: ExportedOperator[] = [];
		let position: Position = 'before';
		let relativeTo = ':=';
		for (const level of this.levels) {
			// the oldest first
			const ops = level.ops.filter(entry => entry.kind !== 'local').reverse();
			ops.forEach((entry, i) => {
				if (entry.kind === 'public') {
					result.push({ assoc: level.assoc, op: entry.op, position, relativeTo });
				}
				position = i === ops.length - 1 ? 'after' : 'at';
				relativeTo = entry.op;
			});
		}
		return result;
	}
}

const ASSOC: Record<string, Assoc> = { L: 'left', R: 'right', N: 'none' };
const POSITION: Record<string, Position> = { T: 'at', B: 'before', A: 'after' };

// The infix operators of an interface file, in their order: the lines "L|R|N,"op",T|A|B,"op";"
export function interfaceOperators(text: string): ExportedOperator[] {
	const result: ExportedOperator[] = [];
	const entry = /([LRN])\s*,\s*"((?:[^"]|"")*)"\s*,\s*([TAB])\s*,\s*"((?:[^"]|"")*)"\s*;/g;
	let match;
	while ((match = entry.exec(text)) !== null) {
		result.push({
			assoc: ASSOC[match[1]],
			op: match[2].replace(/""/g, '"'),
			position: POSITION[match[3]],
			relativeTo: match[4].replace(/""/g, '"')
		});
	}
	return result;
}

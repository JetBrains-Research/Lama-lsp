import { CstNode, ILexingResult, IRecognitionException } from 'chevrotain';
import { DefaultScope as Scope} from './Scope';
import { ExportedOperator } from './infix';
import { Diagnostic } from 'vscode-languageserver';

export class SymbolTable {
  public imports: string[];
  public publicScope: Scope;

  constructor (publicScope: Scope) {
    this.imports = [];
    this.publicScope = publicScope;
  }

}

export class SymbolTables { 
  private readonly symbolTables: {
      [uri: string]: SymbolTable
  };

  private readonly parseTrees: {
      [uri: string]: CstNode
  };

  public importedBy: {
    [uri: string]: Set<string>
  };

  private readonly lexResult: {
    [uri: string]: ILexingResult;
  };

  private readonly parseErrors: {
    [uri: string]: IRecognitionException[]; 
  };

  // the infix operators which each unit exports (see precedence.ts), also for the units which are not open
  private readonly exports: {
    [uri: string]: ExportedOperator[];
  };

  // the diagnostics about infix expressions and definitions (see precedence.ts)
  private readonly infixDiagnostics: {
    [uri: string]: Diagnostic[];
  };

  constructor () {
    this.symbolTables = {};
    this.parseTrees = {};
    this.importedBy = {};
    this.lexResult = {};
    this.parseErrors = {};
    this.exports = {};
    this.infixDiagnostics = {};
  }

  public updateST (uri: string, symbolTable: SymbolTable): void {
    this.symbolTables[uri] = symbolTable;
  }

  public getST (uri: string): SymbolTable | undefined {
    return this.symbolTables[uri];
  } 

  public updatePT (uri: string, parseTree: any): void {
    this.parseTrees[uri] = parseTree;
  }

  public getPT (uri: string): CstNode | undefined {
    return this.parseTrees[uri];
  } 

  public deleteST (uri: string): void {
    if(this.symbolTables[uri]) {
      delete(this.symbolTables[uri]);
    }
  }

  public updateLexResult (uri: string, lexString: ILexingResult | undefined): void {
    if(lexString) this.lexResult[uri] = lexString;
  }

  public getLexResult (uri: string): ILexingResult | undefined {
    return this.lexResult[uri];
  }

  public updateParseErrors (uri: string, parseErrors: IRecognitionException[]): void {
    this.parseErrors[uri] = parseErrors;
  }

  public getParseErrors (uri: string): IRecognitionException[] | undefined {
    return this.parseErrors[uri];
  }

  public updateExports (uri: string, exports: ExportedOperator[]): void {
    this.exports[uri] = exports;
  }

  public getExports (uri: string): ExportedOperator[] | undefined {
    return this.exports[uri];
  }

  public updateInfixDiagnostics (uri: string, diagnostics: Diagnostic[]): void {
    this.infixDiagnostics[uri] = diagnostics;
  }

  public getInfixDiagnostics (uri: string): Diagnostic[] | undefined {
    return this.infixDiagnostics[uri];
  }

  public getSymbolTables (): {[uri: string]: SymbolTable} {
    return this.symbolTables;
  }
  
}

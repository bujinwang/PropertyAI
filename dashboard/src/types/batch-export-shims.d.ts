/**
 * Ambient typings for the legacy batch-export helpers (`src/utils/ExcelExport`,
 * `src/utils/PDFExport`, `src/utils/logger`).
 *
 * `xlsx`, `jspdf` and `winston` were used by the server-side prototype but are
 * not dashboard dependencies, so no `@types/*` packages exist for them here.
 * Declaring the small surface the dashboard calls keeps the dashboard's
 * dependency graph and lockfile untouched.
 */

declare module 'xlsx' {
  export interface WorkSheet {
    '!ref'?: string;
    '!cols'?: Array<{ wch: number }>;
    [cell: string]: any;
  }

  export interface WorkBook {
    SheetNames: string[];
    Sheets: Record<string, WorkSheet>;
  }

  export const utils: {
    book_new(): WorkBook;
    json_to_sheet(data: any[]): WorkSheet;
    book_append_sheet(workbook: WorkBook, worksheet: WorkSheet, name: string): void;
    decode_range(range: string): { s: { r: number; c: number }; e: { r: number; c: number } };
    encode_cell(address: { r: number; c: number }): string;
  };

  export function writeFile(workbook: WorkBook, filename: string): void;
}

declare module 'jspdf' {
  export interface jsPDFOptions {
    orientation?: 'portrait' | 'landscape';
    unit?: string;
    format?: string;
  }

  export class jsPDF {
    constructor(options?: jsPDFOptions);
    internal: { pageSize: { width: number; height: number } };
    output(type: 'blob'): Blob;
    setFontSize(size: number): jsPDF;
    setTextColor(r: number, g?: number, b?: number): jsPDF;
    text(text: string | string[], x: number, y: number, options?: any): jsPDF;
    getTextWidth(text: string): number;
    addPage(): jsPDF;
    getNumberOfPages(): number;
    setPage(page: number): jsPDF;
  }

  export default jsPDF;
}

/** Side-effect-only import that registers the jsPDF `autoTable` plugin. */
declare module 'jspdf-autotable';

declare module 'winston' {
  export interface Logger {
    log(level: string, message: any, ...meta: any[]): Logger;
    info(message: any, ...meta: any[]): Logger;
    warn(message: any, ...meta: any[]): Logger;
    error(message: any, ...meta: any[]): Logger;
    debug(message: any, ...meta: any[]): Logger;
  }

  export const format: {
    combine(...formats: any[]): any;
    timestamp(): any;
    errors(options?: { stack?: boolean }): any;
    json(): any;
    simple(): any;
  };

  export const transports: {
    File: new (options: { filename: string }) => any;
    Console: new (options?: { format?: any }) => any;
  };

  export interface LoggerOptions {
    level?: string;
    format?: any;
    defaultMeta?: Record<string, any>;
    transports?: any[];
  }

  export function createLogger(options?: LoggerOptions): Logger;

  const winston: {
    createLogger: typeof createLogger;
    format: typeof format;
    transports: typeof transports;
  };

  export default winston;
}

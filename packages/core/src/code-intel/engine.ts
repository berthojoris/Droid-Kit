import { z } from 'zod';

export const codeGraphModeSchema = z.enum(['off', 'local', 'shared']);
export type CodeGraphMode = z.infer<typeof codeGraphModeSchema>;

export const sparkshellRequestSchema = z.strictObject({
  argv: z.array(z.string().min(1).max(512)).min(1).max(64),
  maxOutputBytes: z.number().int().min(1024).max(1_048_576).default(65_536),
  timeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
});
export type SparkshellRequest = z.infer<typeof sparkshellRequestSchema>;

export const diagnosticReportSchema = z.strictObject({
  kind: z.enum(['invocation-error', 'diagnostics']),
  exitCode: z.number().int(),
  errorCount: z.number().int().min(0),
  warningCount: z.number().int().min(0),
  diagnostics: z.array(
    z.strictObject({
      file: z.string(),
      line: z.number().int().min(1).optional(),
      code: z.string(),
      severity: z.enum(['error', 'warning']),
      message: z.string(),
    }),
  ),
  rawMessage: z.string().optional(),
});
export type DiagnosticReport = z.infer<typeof diagnosticReportSchema>;

const FORBIDDEN_SHELL_METACHARS = /[\0\r\n]/;

/**
 * Validates a bounded sparkshell request. Rejects empty argv, NUL/newline injection and raw shell
 * wrapper commands (`sh -c`, `cmd /c`, `powershell -Command`).
 */
export const validateSparkshellRequest = (
  raw: SparkshellRequest,
): { valid: true; request: SparkshellRequest } | { valid: false; reason: string } => {
  const parsed = sparkshellRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return { valid: false, reason: parsed.error.issues[0]?.message ?? 'invalid sparkshell input' };
  }
  for (const arg of parsed.data.argv) {
    if (FORBIDDEN_SHELL_METACHARS.test(arg)) {
      return { valid: false, reason: 'argv entries must not contain NUL or line breaks' };
    }
  }
  const cmd = (parsed.data.argv[0] ?? '').toLowerCase();
  const second = parsed.data.argv[1]?.toLowerCase();
  if ((cmd === 'sh' || cmd === 'bash' || cmd === 'zsh') && (second === '-c' || second === '-lc')) {
    return { valid: false, reason: 'raw shell evaluation is forbidden; pass direct argv' };
  }
  if (cmd === 'cmd' && (second === '/c' || second === '/k')) {
    return { valid: false, reason: 'raw cmd.exe evaluation is forbidden; pass direct argv' };
  }
  if (
    (cmd === 'powershell' || cmd === 'pwsh') &&
    (second === '-c' || second === '-command' || second === '-encodedcommand')
  ) {
    return { valid: false, reason: 'raw PowerShell evaluation is forbidden; pass direct argv' };
  }
  return { valid: true, request: parsed.data };
};

const TSC_DIAG_PATTERN = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/;
const TSC_GLOBAL_PATTERN = /^(error|warning)\s+(TS\d+):\s+(.+)$/;

/**
 * Parses TypeScript compiler (`tsc --noEmit`) output into structured diagnostics while clearly
 * distinguishing a failed compiler invocation from found type errors.
 */
export const parseTypeScriptDiagnostics = (
  output: string,
  exitCode: number | null,
): DiagnosticReport => {
  if (exitCode === null) {
    return diagnosticReportSchema.parse({
      kind: 'invocation-error',
      exitCode: -1,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      rawMessage: 'compiler invocation did not exit cleanly with a status code',
    });
  }

  const diagnostics: DiagnosticReport['diagnostics'] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const fileMatch = TSC_DIAG_PATTERN.exec(line);
    if (fileMatch !== null) {
      const file = fileMatch[1];
      const lineStr = fileMatch[2];
      const code = fileMatch[5];
      const message = fileMatch[6];
      if (
        file !== undefined &&
        lineStr !== undefined &&
        code !== undefined &&
        message !== undefined
      ) {
        diagnostics.push({
          file,
          line: Number.parseInt(lineStr, 10),
          code,
          severity: fileMatch[4] === 'warning' ? 'warning' : 'error',
          message,
        });
      }
      continue;
    }
    const globalMatch = TSC_GLOBAL_PATTERN.exec(line);
    if (globalMatch !== null) {
      const code = globalMatch[2];
      const message = globalMatch[3];
      if (code !== undefined && message !== undefined) {
        diagnostics.push({
          file: '<global>',
          code,
          severity: globalMatch[1] === 'warning' ? 'warning' : 'error',
          message,
        });
      }
    }
  }

  if (exitCode !== 0 && diagnostics.length === 0) {
    return diagnosticReportSchema.parse({
      kind: 'invocation-error',
      exitCode,
      errorCount: 0,
      warningCount: 0,
      diagnostics: [],
      rawMessage:
        output.trim().slice(0, 500) || `compiler failed with exit code ${String(exitCode)}`,
    });
  }

  const errorCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningCount = diagnostics.filter((d) => d.severity === 'warning').length;
  return diagnosticReportSchema.parse({
    kind: 'diagnostics',
    exitCode,
    errorCount,
    warningCount,
    diagnostics,
  });
};

export const resolveCodeGraphMode = (rawMode: string | undefined): CodeGraphMode => {
  if (rawMode === 'local' || rawMode === 'shared') return rawMode;
  return 'off';
};

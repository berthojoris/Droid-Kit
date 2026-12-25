import { PortError, type LineProcess, type LineProcessExit } from '@droidkit/core';

import {
  encodeRpcErrorResponse,
  encodeRpcRequest,
  encodeRpcResponse,
  extractSessionNotification,
  parseRpcInbound,
  permissionOptionSchema,
  type PermissionOption,
  type RpcRequest,
} from './protocol.js';

export interface RpcChannelOptions {
  readonly requestTimeoutMs?: number;
  readonly onNotification: (notification: unknown) => void;
  readonly onProtocolError: (error: Error) => void;
  readonly onExit: (exit: LineProcessExit) => void;
  /** A permission request has no implicit approval path; the default is cancel. */
  readonly permissionDecision?: (request: RpcRequest) => PermissionOption;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export class RpcRemoteError extends Error {
  readonly rpcCode: number;

  constructor(method: string, code: number, message: string) {
    super(`rpc ${method} failed (${String(code)}): ${message}`);
    this.name = 'RpcRemoteError';
    this.rpcCode = code;
  }
}

/**
 * Newline-delimited JSON-RPC peer for `droid exec --input-format stream-jsonrpc`.
 *
 * The peer answers server requests conservatively: permission prompts are cancelled unless an
 * explicit policy callback returns another single-use option, and user questions are cancelled.
 */
export class RpcChannel {
  private readonly pending = new Map<string, PendingRequest>();
  private readonly requestTimeoutMs: number;
  private readonly options: RpcChannelOptions;
  private nextId = 0;
  private closed = false;
  private exit: LineProcessExit | null = null;
  private readonly readPromise: Promise<void>;
  private readonly exitPromise: Promise<void>;

  constructor(
    private readonly transport: LineProcess,
    options: RpcChannelOptions,
  ) {
    this.options = options;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.readPromise = this.readLoop();
    this.exitPromise = this.watchExit();
  }

  request(method: string, params?: unknown): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new PortError('io', `rpc channel is closed; cannot call ${method}`));
    }
    const id = String((this.nextId += 1));
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new PortError('io', `rpc ${method} timed out`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      void this.transport
        .writeLine(encodeRpcRequest(id, method, params))
        .catch((error: unknown) => {
          this.settle(id);
          reject(error instanceof Error ? error : new PortError('io', String(error)));
        });
    });
  }

  async close(): Promise<void> {
    if (this.closed) {
      await this.transport.exit;
      await this.readPromise;
      return;
    }
    this.closed = true;
    this.rejectPending(new PortError('aborted', 'rpc channel was closed'));
    await this.transport.terminate();
    await this.exitPromise;
    await this.readPromise;
  }

  private async readLoop(): Promise<void> {
    try {
      for await (const line of this.transport.lines) {
        if (this.closed) continue;
        let message: ReturnType<typeof parseRpcInbound>;
        try {
          message = parseRpcInbound(line);
        } catch (error) {
          this.fail(
            new PortError(
              'io',
              error instanceof Error ? error.message : 'rpc stream contained malformed JSON',
              error,
            ),
          );
          return;
        }
        await this.handle(message);
      }
    } catch (error) {
      if (!this.closed) {
        this.fail(error instanceof Error ? error : new PortError('io', String(error)));
      }
    }
  }

  private async watchExit(): Promise<void> {
    const exit = await this.transport.exit;
    this.exit = exit;
    this.options.onExit(exit);
    if (!this.closed) {
      this.closed = true;
      this.rejectPending(
        new PortError(
          'io',
          `droid exec exited before the protocol completed (${exit.status}${exit.code === null ? '' : `, code ${String(exit.code)}`})`,
        ),
      );
    }
  }

  private async handle(message: ReturnType<typeof parseRpcInbound>): Promise<void> {
    if (message.type === 'response') {
      if (message.id === null) {
        this.fail(new PortError('io', 'rpc error response did not carry a request id'));
        return;
      }
      const key = String(message.id);
      const pending = this.pending.get(key);
      if (pending === undefined) return;
      this.settle(key);
      if (message.error !== undefined) {
        pending.reject(
          new RpcRemoteError(pending.method, message.error.code, message.error.message),
        );
        return;
      }
      pending.resolve(message.result);
      return;
    }

    if (message.type === 'notification') {
      const notification = extractSessionNotification(message);
      if (notification !== undefined) {
        this.options.onNotification(notification);
      }
      return;
    }

    await this.answerRequest(message);
  }

  private async answerRequest(request: RpcRequest): Promise<void> {
    if (request.method === 'droid.request_permission') {
      const selected = permissionOptionSchema.safeParse(
        this.options.permissionDecision?.(request) ?? 'cancel',
      );
      await this.write(
        encodeRpcResponse(request.id, {
          selectedOption: selected.success ? selected.data : 'cancel',
        }),
      );
      return;
    }
    if (request.method === 'droid.ask_user') {
      await this.write(encodeRpcResponse(request.id, { cancelled: true, answers: [] }));
      return;
    }
    await this.write(encodeRpcErrorResponse(request.id, -32601, 'client does not support method'));
  }

  private async write(line: string): Promise<void> {
    if (this.closed) return;
    try {
      await this.transport.writeLine(line);
    } catch (error) {
      this.fail(error instanceof Error ? error : new PortError('io', String(error)));
    }
  }

  private settle(id: string): void {
    const pending = this.pending.get(id);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending(error);
    this.options.onProtocolError(error);
    void this.transport.terminate();
  }

  private rejectPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(error);
    }
  }

  /** The exit that ended the transport, for diagnostics in the event stream. */
  get lastExit(): LineProcessExit | null {
    return this.exit;
  }
}

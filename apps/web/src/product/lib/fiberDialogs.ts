// Promise-based dialog bridge between non-React Fiber SDK callbacks
// (BrowserStorage.onUnlock, fiberlsp onConfirm) and the React dialog host.

export type FiberConfirmRequest =
  | { kind: "pay"; amount: bigint; feeBudget: bigint }
  | {
      kind: "close";
      fee: bigint;
      localAmount: bigint;
      remoteAmount: bigint;
    }
  | {
      kind: "open";
      fundingAmount: bigint;
      remoteFundingAmount: bigint;
      maxFundingFee: bigint;
    };

export type FiberDialogState =
  | { kind: "passphrase"; reason: "create" | "unlock" }
  | { kind: "confirm"; request: FiberConfirmRequest };

type Entry = {
  state: FiberDialogState;
  resolve: (value: never) => void;
  reject?: (reason: Error) => void;
};

type Listener = (state: FiberDialogState | null) => void;

let current: Entry | null = null;
const queue: Entry[] = [];
const listeners = new Set<Listener>();

function emit(): void {
  const state = current?.state ?? null;
  for (const listener of listeners) listener(state);
}

function enqueue(entry: Entry): void {
  if (current) {
    queue.push(entry);
    return;
  }
  current = entry;
  emit();
}

function advance(): void {
  const entry = current;
  current = queue.shift() ?? null;
  emit();
  return void entry;
}

export function subscribeFiberDialog(listener: Listener): () => void {
  listeners.add(listener);
  listener(current?.state ?? null);
  return () => {
    listeners.delete(listener);
  };
}

export function requestPassphrase(reason: "create" | "unlock"): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    enqueue({
      state: { kind: "passphrase", reason },
      resolve: resolve as (value: never) => void,
      reject,
    });
  });
}

export function requestFiberConfirm(request: FiberConfirmRequest): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    enqueue({
      state: { kind: "confirm", request },
      resolve: resolve as (value: never) => void,
    });
  });
}

export function resolvePassphrase(value: string): void {
  if (!current || current.state.kind !== "passphrase") return;
  const entry = current;
  const resolve = entry.resolve as unknown as (value: string) => void;
  advance();
  resolve(value);
}

export function cancelPassphrase(): void {
  if (!current || current.state.kind !== "passphrase") return;
  const entry = current;
  const reject = entry.reject;
  advance();
  reject?.(new Error("A passphrase is required to store channel state."));
}

export function resolveFiberConfirm(value: boolean): void {
  if (!current || current.state.kind !== "confirm") return;
  const entry = current;
  const resolve = entry.resolve as unknown as (value: boolean) => void;
  advance();
  resolve(value);
}

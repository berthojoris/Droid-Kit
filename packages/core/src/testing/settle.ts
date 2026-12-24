/**
 * Defers an operation to a microtask so validation failures become rejected
 * promises. Port methods are asynchronous, so callers must be able to observe
 * every failure through `await` or `.catch`.
 */
export const settle = <T>(operation: () => T): Promise<T> => Promise.resolve().then(operation);

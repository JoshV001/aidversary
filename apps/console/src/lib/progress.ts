let inFlight = 0;
const listeners = new Set<(count: number) => void>();

function emit() {
  for (const listener of listeners) listener(inFlight);
}

export function beginRequest() {
  inFlight += 1;
  emit();
}

export function endRequest() {
  inFlight = Math.max(0, inFlight - 1);
  emit();
}

export function subscribeProgress(listener: (count: number) => void): () => void {
  listeners.add(listener);
  listener(inFlight);
  return () => listeners.delete(listener);
}

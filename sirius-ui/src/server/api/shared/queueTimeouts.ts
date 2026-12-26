// Emit one server-side alert per queue per burst, without logging message data.
export function createTimeoutMonitor() {
  const recent = new Map<string, number[]>();
  return (queue: string, now = Date.now()) => {
    const times = (recent.get(queue) ?? []).filter((time) => now - time < 60000);
    const alert = times.length === 2;
    recent.set(queue, [...times.slice(-2), now]);
    return alert;
  };
}

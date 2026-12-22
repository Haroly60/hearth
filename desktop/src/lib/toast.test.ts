import { expect, test, vi } from "vitest";

import { useToast } from "./toast";

vi.useFakeTimers();
const t = () => useToast.getState();

test("a note goes by itself, never from under the pointer", () => {
  t().show({ text: "a" });
  vi.advanceTimersByTime(4000);
  t().hold(true);
  vi.advanceTimersByTime(60_000);
  expect(t().toast?.text).toBe("a");
  t().hold(false);
  vi.advanceTimersByTime(1900);
  expect(t().toast).not.toBeNull();
  vi.advanceTimersByTime(200);
  expect(t().toast).toBeNull();
});

test("one with a button stays longer; a new one has its own time", () => {
  t().show({ text: "a", action: { label: "x", run() {} } });
  vi.advanceTimersByTime(6000);
  expect(t().toast).not.toBeNull();
  t().show({ text: "b" });
  vi.advanceTimersByTime(4000);
  expect(t().toast?.text).toBe("b");
  vi.advanceTimersByTime(600);
  expect(t().toast).toBeNull();
});

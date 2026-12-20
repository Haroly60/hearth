import { describe, expect, it } from "vitest";

import { silentSources } from "./sources";

describe("who did not answer", () => {
  it("is named, the rest of the reasons left out", () => {
    expect(silentSources("не ответили YouTube и hitparad — попробуй позже; нет подходящих кандидатов в источниках")).toBe("не ответили YouTube и hitparad");
    expect(silentSources("YouTube временно не отдаёт музыку этому адресу — попробуй позже; не ответил hitparad — попробуй позже")).toBe(
      "YouTube не отвечает, не ответил hitparad",
    );
  });
  it("is nobody when the track is just not there", () => {
    expect(silentSources("нет подходящих кандидатов в источниках")).toBeNull();
    expect(silentSources(undefined)).toBeNull();
  });
});

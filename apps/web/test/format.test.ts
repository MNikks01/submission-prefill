import { describe, expect, it } from "vitest";
import { kb, kept, label, when } from "@/lib/format";
import { statusTone } from "@/app/ui";

describe("format helpers", () => {
  it("formats sizes, accuracy, labels and times", () => {
    expect(kb(10)).toBe("1 KB");
    expect(kb(2_500_000)).toBe("2.4 MB");
    expect(kept(20, 3)).toBe("85%");
    expect(kept(0, 0)).toBe("—");
    expect(label("sme_fire")).toBe("sme fire");
    expect(when("2026-12-09T05:30:00.000Z")).toBe("2026-12-09 05:30");
  });

  it("colours statuses", () => {
    expect(statusTone("approved")).toBe("good");
    expect(statusTone("review")).toBe("warn");
    expect(statusTone("failed")).toBe("bad");
    expect(statusTone("queued")).toBe("neutral");
  });
});

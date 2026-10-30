import { beforeEach, describe, expect, it } from "vitest";
import { addTestGrid } from "@/components/editor/actions";
import { useEditor } from "@/lib/editor/store";
import { leaves } from "@/lib/scene";
import { DEFAULT_TEST_GRID, steps, testGrid } from "@/lib/testGrid";

describe("material test grid", () => {
  beforeEach(() => useEditor.getState().newDesign());

  it("spreads speeds across and powers down, one colour per square", () => {
    expect(steps(300, 1500, 5, 10)).toEqual([300, 600, 900, 1200, 1500]);
    const { group, settings } = testGrid({ ...DEFAULT_TEST_GRID, cols: 3, rows: 2 }, []);
    expect(leaves([group])).toHaveLength(6);
    expect(new Set(settings.map((s) => s.color)).size).toBe(6);
    expect(settings.map((s) => [s.speed, s.power])).toEqual([[300, 30], [900, 30], [1500, 30], [300, 90], [900, 90], [1500, 90]]);
  });

  it("adds the card and fills in each step as one undo step", async () => {
    await addTestGrid({ ...DEFAULT_TEST_GRID, operation: "score", cols: 2, rows: 2, speeds: [1000, 2000], powers: [20, 40] });
    const st = useEditor.getState();
    expect(st.scene.objects).toHaveLength(1);
    const rows = st.scene.operations;
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.operation === "score")).toBe(true);
    expect(rows.map((r) => [r.speed, r.power]).sort()).toEqual([[1000, 20], [1000, 40], [2000, 20], [2000, 40]]);
    useEditor.getState().undo();
    expect(useEditor.getState().scene.objects).toHaveLength(0);
  });
});

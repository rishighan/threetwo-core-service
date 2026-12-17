import { registry } from "../../../utils/settings/registry";
import { validateValue } from "../../../utils/settings/validate";

const enabled = registry.get("acquisition.autodownload.enabled")!;
const minScore = registry.get("acquisition.autodownload.minScore")!;

describe("autodownload settings defs", () => {
	it("defaults to off with a minimum score of 80, applied live", () => {
		expect(enabled).toMatchObject({ type: "boolean", default: false, apply: "live" });
		expect(minScore).toMatchObject({ type: "number", default: 80, min: 0, max: 100, apply: "live" });
	});
	it("minScore help says a candidate with no year is never auto-downloaded", () => {
		expect(minScore.help).toMatch(/no year in the title are never downloaded automatically/);
	});
	it("shares the Auto-download group", () => {
		expect(enabled.group).toBe("Acquisition/Auto-download");
		expect(minScore.group).toBe("Acquisition/Auto-download");
		expect(registry.groups()).toContain("Acquisition/Auto-download");
	});
	it.each([0, 80, 100])("accepts minScore %p", (v) => {
		expect(validateValue(minScore, v)).toBeNull();
	});
	it.each([-1, 101, "80", NaN, true])("rejects minScore %p", (v) => {
		expect(validateValue(minScore, v)).not.toBeNull();
	});
	it("rejects a non-boolean enabled", () => {
		expect(validateValue(enabled, "yes")).not.toBeNull();
	});
});

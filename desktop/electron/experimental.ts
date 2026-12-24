// Experimental versions (owner 2026-12-24): big changes for whoever wants to try them, by a button of their own and only in the beta
// tester's mode. Releases tagged `v1.3.0-exp.1`; their update files are named experimental*.yml, not latest*.yml / exp*.yml: the
// branch «Ранний доступ» of 1.2.2 and older takes the newest pre-release by itself, and with no file it knows it stays where it is.
// They bring no database migrations (checked in the workflow), so the way back to the stable version is open.
export interface Release {
  tag_name: string;
  prerelease: boolean;
  draft: boolean;
  body: string | null;
  assets: { name: string }[];
}
export interface Experimental {
  version: string;
  notes: string;
}

const EXP = /^v(\d+)\.(\d+)\.(\d+)-exp\.(\d+)$/;
const parts = (v: string): number[] => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-[a-z]+\.(\d+))?$/.exec(v);
  return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? Infinity : +m[4]] : [0, 0, 0, 0];
};
export function newer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i >= 0 && x[i] > y[i];
}
export const isExperimental = (v: string) => EXP.test(`v${v.replace(/^v/, "")}`);
export const feedFile = (platform: string) => (platform === "linux" ? "experimental-linux.yml" : platform === "darwin" ? "experimental-mac.yml" : "experimental.yml");

/** the newest one this system has files of and the installed version is older than */
export function pickExperimental(list: Release[], current: string, platform: string): Experimental | null {
  const fit = list.filter((r) => !r.draft && r.prerelease && EXP.test(r.tag_name) && newer(r.tag_name, current) && r.assets.some((a) => a.name === feedFile(platform)));
  const best = fit.reduce<Release | null>((a, r) => (!a || newer(r.tag_name, a.tag_name) ? r : a), null);
  return best && { version: best.tag_name.slice(1), notes: (best.body ?? "").replace(/^#+ */gm, "").replace(/\*\*/g, "").slice(0, 2000) };
}

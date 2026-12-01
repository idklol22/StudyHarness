import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Windows without Developer Mode / admin cannot create file symlinks (EPERM). Probe once.
export const canSymlink: boolean = (() => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-symlink-probe-"));
	try {
		fs.writeFileSync(path.join(dir, "a"), "");
		fs.symlinkSync(path.join(dir, "a"), path.join(dir, "b"), "file");
		return true;
	} catch { return false; }
	finally { fs.rmSync(dir, { recursive: true, force: true }); }
})();

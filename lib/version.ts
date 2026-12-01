/** One shared version formatter for every user-visible version surface.
 *
 *  The full semver remains the single source of truth (package.json via
 *  LH_VERSION, or the updater's reported version); this only decides how it
 *  is spelled to a person:
 *    "1.0.0-beta.1" → "1.0 Beta 1"
 *    "1.0.0"        → "1.0"
 *    "1.2.3"        → "1.2.3"
 *
 *  The unformatted semver stays available to callers for a tooltip or copy
 *  button, so a prerelease is still identifiable byte-for-byte. */
export function formatVersion(version: string): string {
	if (typeof version !== "string" || !version) return version;
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
	if (!match) return version;
	const [, major, minor, patch, prerelease] = match;
	if (prerelease) {
		const beta = /^beta\.(\d+)$/i.exec(prerelease);
		return beta ? `${major}.${minor} Beta ${beta[1]}` : version;
	}
	return patch === "0" ? `${major}.${minor}` : version;
}

/** Whether a semver string denotes a prerelease (a "-" suffix). Used by the
 *  updater: prerelease installs must keep seeing later prereleases and the
 *  final stable release. */
export function isPrerelease(version: string): boolean {
	return typeof version === "string" && /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+/.test(version);
}

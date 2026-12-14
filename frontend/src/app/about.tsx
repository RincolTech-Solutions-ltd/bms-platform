import { version as PACKAGE_VERSION } from '../../package.json';

// Which app this is (issue #1097, ADR-161): the version as Semantic Versioning from frontend/package.json, and a build number that
// only goes up, the run number of the Deploy workflow that built the web image (VITE_BMS_BUILD_NUMBER, passed in as VITE_BMS_BUILD
// is, #576). Shown as "Version 0.1.0 (build 412)" in the About row at the bottom of More and the settings pages and under the
// sign-in form, with the sha tag as the smaller second line of the About row; sent with every feedback item. A build without the
// number (a local or test build) says "(dev build)", never an empty line. The Maven 0.1.0-SNAPSHOT string never shows here: only
// MAJOR.MINOR.PATCH is read from the package version.

/** The company that makes the software, named in the footer on every host, a business's own branded host included. */
export const MAKER = 'Rincol Tech Solutions Ltd';

/** MAJOR.MINOR.PATCH of `raw`, without any pre-release or build part; 0.0.0 if it has none. */
export function semver(raw: string = PACKAGE_VERSION): string {
  return /^\d+\.\d+\.\d+/.exec(raw.trim())?.[0] ?? '0.0.0';
}

/** The build number the web image was built with, digits only, or '' in a build without it. Read at call time so a test can set it. */
export function buildNumber(raw: string | undefined = import.meta.env.VITE_BMS_BUILD_NUMBER): string {
  const value = (raw ?? '').trim();
  return /^[1-9]\d{0,9}$/.test(value) ? value : '';
}

/** The sha tag of the build (sha-xxxxxxx), or '' in a build without it. */
export function buildSha(raw: string | undefined = import.meta.env.VITE_BMS_BUILD): string {
  return (raw ?? '').trim();
}

/** "Version 0.1.0 (build 412)", or "Version 0.1.0 (dev build)" with no build number. */
export function versionLine(version = semver(), build = buildNumber()): string {
  return `Version ${version} (${build ? `build ${build}` : 'dev build'})`;
}

/** The footer's copyright line, with the year of `now`, so it never goes stale. The copyright sign only: no other mark. */
export function copyrightLine(now: Date = new Date()): string {
  // business-day-ok: the copyright year is the device's own year, not a business record; at most a few hours off at New Year.
  return `© ${now.getFullYear()} ${MAKER}. All rights reserved.`;
}

/** What a feedback item carries about the app it was sent from (issue #1097): the version, the build number and the sha tag. */
export function clientBuildFields(): { client_version: string; client_build_number: string; client_sha: string } {
  return { client_version: semver(), client_build_number: buildNumber(), client_sha: buildSha() };
}

/** The About row at the bottom of More and the settings pages: the version line, and the sha tag smaller under it for support. */
export function AboutApp() {
  const sha = buildSha();
  return (
    <section className="about-app" aria-label="About this app" data-testid="about-app">
      <h2 className="about-app-title">About</h2>
      <p className="about-app-version">{versionLine()}</p>
      {sha && <p className="about-app-sha">{sha}</p>}
    </section>
  );
}

/** The version line in small quiet text, under the sign-in form. */
export function VersionNote() {
  return (
    <p className="version-note" data-testid="version-note">
      {versionLine()}
    </p>
  );
}

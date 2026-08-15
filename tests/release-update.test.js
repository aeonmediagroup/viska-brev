import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const UPDATE_URL = "https://getviska.app/data/viska-brev-updates.json";
const DOWNLOAD_BASE_URL = "https://getviska.app/downloads";

describe("self-hosted Gecko update release", () => {
  it("keeps the packaged manifest, release data, and update manifest aligned", async () => {
    const manifest = JSON.parse(await readFile("viska-brev/manifest.json", "utf8"));
    const gecko = manifest.browser_specific_settings.gecko;
    const versioned = `viska-brev-${manifest.version}.xpi`;
    const bytes = await readFile(`downloads/${versioned}`);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const versions = JSON.parse(await readFile("data/versions.json", "utf8"));
    const updates = JSON.parse(await readFile("data/viska-brev-updates.json", "utf8"));
    const entry = updates.addons[gecko.id].updates[0];

    expect(gecko).toMatchObject({
      id: "viska-brev@idealvision.se",
      strict_min_version: "128.0",
      update_url: UPDATE_URL
    });
    expect(versions.brev).toMatchObject({
      version: manifest.version,
      xpi: { file: versioned, sha256 }
    });
    expect(entry).toEqual({
      version: manifest.version,
      update_link: `${DOWNLOAD_BASE_URL}/${versioned}`,
      update_hash: `sha256:${sha256}`,
      applications: { gecko: { strict_min_version: "128.0" } }
    });
  });
});

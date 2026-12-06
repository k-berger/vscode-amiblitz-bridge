#!/usr/bin/env python3
"""Build a .vsix for the AmiBlitz Bridge extension without Node/vsce.

Usage: python3 scripts/package.py            -> amiblitz-bridge-<version>.vsix in the project root
Install: code --install-extension amiblitz-bridge-<version>.vsix
"""
import fnmatch
import json
import os
import sys
import zipfile
from xml.sax.saxutils import escape

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    with open(os.path.join(ROOT, "package.json"), encoding="utf-8") as f:
        pkg = json.load(f)
    name, version, publisher = pkg["name"], pkg["version"], pkg["publisher"]
    patterns = pkg.get("files", []) + ["package.json"]

    files = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in ("node_modules", "build")]
        for fn in filenames:
            rel = os.path.relpath(os.path.join(dirpath, fn), ROOT).replace(os.sep, "/")
            if any(fnmatch.fnmatch(rel, p) for p in patterns):
                files.append(rel)
    files.sort()

    manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="{escape(name)}" Version="{escape(version)}" Publisher="{escape(publisher)}" />
    <DisplayName>{escape(pkg.get("displayName", name))}</DisplayName>
    <Description xml:space="preserve">{escape(pkg.get("description", ""))}</Description>
    <Tags></Tags>
    <Categories>{escape(",".join(pkg.get("categories", [])))}</Categories>
    <GalleryFlags>Public</GalleryFlags>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{escape(pkg["engines"]["vscode"])}" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value="" />
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace" />
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value="" />
    </Properties>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
  </Assets>
</PackageManifest>
"""
    exts = sorted({os.path.splitext(f)[1] for f in files if os.path.splitext(f)[1]})
    types = "".join(f'<Default Extension="{e}" ContentType="application/octet-stream" />' for e in exts
                    if e not in (".json", ".js", ".md"))
    content_types = ('<?xml version="1.0" encoding="utf-8"?>'
                     '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                     '<Default Extension=".vsixmanifest" ContentType="text/xml" />'
                     '<Default Extension=".json" ContentType="application/json" />'
                     '<Default Extension=".js" ContentType="application/javascript" />'
                     '<Default Extension=".md" ContentType="text/markdown" />'
                     f'{types}</Types>')

    out = os.path.join(ROOT, f"{name}-{version}.vsix")
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("extension.vsixmanifest", manifest)
        z.writestr("[Content_Types].xml", content_types)
        for rel in files:
            z.write(os.path.join(ROOT, rel), "extension/" + rel)
    print(out)
    for rel in files:
        print("  ", rel)


if __name__ == "__main__":
    sys.exit(main())

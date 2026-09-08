---
name: GitHub REST deploy-tree integrity
description: Preventing silently truncated source files when constructing GitHub deployment commits through the REST API
---

Never build a GitHub blob from shell or file-reader output that may have been truncated. Before updating the branch ref, compare each remote blob SHA and size with `git hash-object` and the local tracked file size.

**Why:** A deployment tree accepted suffix-only contents for several large Python modules. GitHub and Railway treated the commit as valid, but both Telegram services crashed because their modules began in the middle of indented code.

**How to apply:** Read complete files with a byte limit above their measured size, verify the callback's returned byte count, upload blobs, then compare the recursive remote tree against local hashes for every deployment path. Compile/import-check runtime entrypoints before release.
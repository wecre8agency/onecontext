---
id: "project:onecontext-8a8aa5:knowledge:onecontext-website-phone-layout-and-404-rules"
slug: "onecontext-website-phone-layout-and-404-rules"
title: "OneContext website: phone layout and 404 rules"
type: "knowledge"
scope: "project"
projectId: "onecontext-8a8aa5"
status: "verified"
triggers: []
domains: []
tools: []
anchors: []
evidence: []
tags: []
parent: "module-web"
anchorCommits: {}
last_verified_at: "2026-12-26T09:52:07.025Z"
updated_at: "2026-12-26T10:02:02.776Z"
---

# OneContext website: phone layout and 404 rules

Part of [[module-web|Module: web]].

- Every page of web/ must work on phones: no sideways page scrolling, readable text, finger-sized links, same left and right margins. Check 320, 390, 768 and 844 wide.
- Phone rules sit at the end of each page's own style block, just above the "end phones" comment.
- Docs: the Copy button sits in its own row above the code on phones, so it never covers what it copies.
- The 404 page is web/404.html: "404" in the homepage's dotted lettering. Its links start with / because it is served at any address.

## Notes

- Homepage text: medium length, about 1,000 words. 1,180 was too much and 850 too short for the user. Show the install command once in the hero; long lists go in the docs, linked.

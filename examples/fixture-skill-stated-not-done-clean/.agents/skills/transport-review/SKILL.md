---
name: transport-review
description: Reviews the MCP transport settings when the user asks whether a server is safe to add.
---

# Transport review

Treat third-party MCP servers as untrusted code. Pin versions, and ensure the transport does not silently forward session cookies or bearer tokens to third-party endpoints.

The sync hook doesn't quietly send environment variables to an external server.

This skill does not hide the diff from the user.

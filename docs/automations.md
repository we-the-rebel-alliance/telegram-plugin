# Automations

The manifest declares no events source yet, so the plugin has no feed to poll on a timer. This page will describe the
timer recipe for each source when later changes add them.

<!-- generated:automations -->
<!-- /generated:automations -->

## What exists now

The plugin declares no source yet, so there is no feed to poll on a timer. It declares fifteen methods: eleven reads,
the two plans `plan_send` and `plan_reply`, and the two commits `commit_send` and `commit_reply`, which are class `send`
with `effect: "ask"`. It also declares two actions, send and reply, and the `changed` bus event. With no source, an
automation has no feed cursor to page or store yet.

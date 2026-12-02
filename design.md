---
name: Relaydesk
description: A local group publishing dashboard with a dark green workspace rail.
platforms: [web]
colors:
  background: "#f5f6f2"
  surface: "#ffffff"
  text-primary: "#172722"
  text-secondary: "#52655e"
  accent: "#1c593e"
  on-accent: "#ffffff"
  border: "#84958c"
  focus: "#2d7557"
typography:
  headline:
    fontFamily: system-ui
    fontSize: "32px"
    fontWeight: 750
    lineHeight: "1.05"
  body:
    fontFamily: system-ui
    fontSize: "16px"
    fontWeight: 400
    lineHeight: "1.55"
  label:
    fontFamily: system-ui
    fontSize: "14px"
    fontWeight: 650
    lineHeight: "1.4"
spacing:
  base: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
rounded:
  control: "8px"
  panel: "12px"
components:
  button-primary:
    background: "{colors.accent}"
    text-color: "{colors.on-accent}"
    radius: "{rounded.control}"
    height: "44px"
contrast:
  body-on-page:
    foreground: text-primary
    background: background
  secondary-on-paper:
    foreground: text-secondary
    background: surface
  action-label:
    foreground: on-accent
    background: accent
  focus-on-page:
    foreground: focus
    background: background
    usage: ui
---

## Overview

The dark green workspace rail frames a light drafting surface.

## Composition

Show the connection first, then the message editor and destination list. Put the review action under the draft.

## Colors

Green marks the primary action and confirmed deliveries. Error text uses deep red on a pale red surface.

## Typography

Use the system sans-serif. Page headings scale from 32 px to 46 px and body text stays between 14 px and 16 px.

## Layout

Place the editor and destination list side by side on desktop. Stack them on smaller screens.

## Components

Keep controls at least 44 px tall. Use text for connection and delivery states.

## Graphics & Effects

The workspace mark uses three short bars. The Telegram sign-in panel displays the QR code.

## Motion

None.

## Guardrails

Keep destination names visible during review. Allow long lists to scroll within the panel.

"use client";

import { useEffect } from "react";
import { keepThemeColor } from "@/lib/theme";

/**
 * Keeps the theme in step on every page (lib/theme.ts keepThemeColor): it follows another tab's choice, and keeps the browser-bar
 * colour of a chosen theme in the head across client moves. Draws nothing.
 */
export function ThemeColorKeeper() {
  useEffect(() => keepThemeColor(), []);
  return null;
}

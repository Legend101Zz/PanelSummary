"use client";

import { useEffect } from "react";
import { keepThemeColor } from "@/lib/theme";

/** Keeps the browser-bar colour of a chosen theme in the head across client moves (lib/theme.ts keepThemeColor). Draws nothing. */
export function ThemeColorKeeper() {
  useEffect(() => keepThemeColor(), []);
  return null;
}

import type { ComponentType } from "react";
import type { ShareMenuProps } from "./ShareMenu";

/** The menu is a file of its own. It is loaded once, when somebody goes for a Share button, so that a page with such a button is hardly larger. */
let menu: ComponentType<ShareMenuProps> | null = null;
export const loadedMenu = () => menu;
/** A load that failed is tried again by the next one. */
export const loadMenu = async (): Promise<void> => {
  menu ??= (await import("./ShareMenu")).ShareMenu;
};

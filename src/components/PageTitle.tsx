import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

/** Titolo di una pagina con la sua icona. */
export function PageTitle({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="page-title">
      <Icon name={icon} size={22} className="page-title-icon" />
      <h1>{children}</h1>
    </div>
  );
}

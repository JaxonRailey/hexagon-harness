import { lazy, Suspense, type ComponentType } from "react";
import { t } from "../i18n";

/** Limita l'attesa alla vista richiesta, lasciando attivi navigazione, chat e conferme. */
export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>) {
  const View = lazy(() => load().then(component => ({ default: component })));
  return function LazyView(props: P) {
    return (
      <Suspense fallback={<span role="status">{t.common.loading}</span>}>
        <View {...props} />
      </Suspense>
    );
  };
}

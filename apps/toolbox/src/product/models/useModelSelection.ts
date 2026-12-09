import { useLiveQuery } from "dexie-react-hooks";
import { database } from "../infrastructure/app-context";
import { useProductUI } from "../ui-state";

export function useModelSelection() {
  const selected = useProductUI((state) => state.selected);
  const providers = useLiveQuery(() => database.providers.toArray()) ?? [];
  const selections = providers.flatMap((provider) =>
    provider.models.map((model) => ({ provider, model })),
  );
  const selection =
    selections.find(
      (item) => `${item.provider.id}:${item.model.id}` === selected,
    ) ?? selections[0];
  return { providers, selections, selection };
}

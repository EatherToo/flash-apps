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
      (item) => item.provider.id === selected?.providerId && item.model.id === selected.modelId,
    ) ?? (selected === null ? selections[0] : undefined);
  return { providers, selections, selection };
}

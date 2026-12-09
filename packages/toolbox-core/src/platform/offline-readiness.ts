/** Platform installation alone is not evidence that the native cache retained its
 * responses. Read actual bytes; never write a second application cache here. */
export async function hasReadableOfflineResources(
  cache: Pick<CacheStorage, "match">,
  resources: readonly string[],
): Promise<boolean> {
  if (!resources.length) return false;
  try {
    for (const resource of resources) {
      const response = await cache.match(resource, { ignoreSearch: true });
      if (!response?.ok || !(await response.clone().arrayBuffer()).byteLength)
        return false;
    }
    return true;
  } catch {
    return false;
  }
}

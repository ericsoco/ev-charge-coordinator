<script lang="ts">
  /**
   * Render-everything stand-in for `virtua/svelte` in component tests —
   * jsdom has no layout, so there is nothing to virtualize. Keeps the
   * real component's props (data/getKey/children snippet) so Messages
   * runs unmodified under the mock.
   */
  import type { Snippet } from 'svelte';

  interface Props {
    data: readonly unknown[];
    children: Snippet<[item: unknown, index: number]>;
    getKey?: (item: unknown, index: number) => string | number;
  }

  let { data, children, getKey }: Props = $props();
</script>

<div class="fake-vlist">
  {#each data as item, index (getKey !== undefined ? getKey(item, index) : index)}
    {@render children(item, index)}
  {/each}
</div>
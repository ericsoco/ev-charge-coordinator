<script lang="ts">
  import { SPINNER_CLASS } from './spinner';

  /** Page-level "loading" state: the shared ring + an optional live label. */
  let { label = 'Loading…' }: { label?: string } = $props();
</script>

<div class="loader" role="status" aria-live="polite">
  <div class={SPINNER_CLASS} aria-hidden="true"></div>
  {#if label !== ''}
    <span class="label">{label}</span>
  {/if}
</div>

<style>
  .loader {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .label {
    opacity: 0.7;
    font-size: 0.95rem;
  }
</style>
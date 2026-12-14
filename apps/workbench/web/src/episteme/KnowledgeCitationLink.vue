<script setup lang="ts">
import { computed, inject } from "vue";
import { answerCitationsKey } from "./answer-citations";
import { useKnowledgeLabels } from "./knowledge-links";
const props = defineProps<{ node: { href: string; title?: string | null; text: string } }>();
const context = inject(answerCitationsKey);
const citation = computed(() => context?.items.value.get(props.node.href));
const safeHref = computed(() => /^(https?:|mailto:|#|\/(?!\/))/i.test(props.node.href) ? props.node.href : null);
const { text } = useKnowledgeLabels();
</script>
<template>
  <button v-if="citation" type="button" class="knowledge-inline-citation" :title="citation.source.title" :aria-label="`${text('查看依据', 'Open source')} ${citation.number}: ${citation.source.title}`" @click="context?.open(citation.source)">{{ citation.number }}</button>
  <a v-else-if="safeHref" :href="safeHref" :title="node.title ?? undefined" target="_blank" rel="noopener noreferrer">{{ node.text }}</a>
  <span v-else>{{ node.text }}</span>
</template>
<style scoped>
.knowledge-inline-citation { display: inline-flex; align-items: center; justify-content: center; vertical-align: .2em; min-width: 18px; height: 18px; padding: 0 4px; margin-inline-start: 3px; border: 1px solid var(--el-border-color-lighter); border-radius: 5px; background: var(--el-fill-color-lighter); color: var(--brand-link, var(--el-color-primary)); font: inherit; font-size: 10px; line-height: 1; font-weight: var(--font-medium); cursor: pointer; }
.knowledge-inline-citation:hover { background: var(--el-color-primary-light-9); border-color: var(--el-color-primary-light-7); }
.knowledge-inline-citation:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
</style>

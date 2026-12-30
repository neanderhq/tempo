'use client';
import { useEffect } from 'react';
import { tabTitle } from '../lib/page-title';

/** For what the server cannot know beforehand, such as a page that failed. Leaving brings back what the tab said before. */
export function TabTitle({ page }: { page: string }) {
  useEffect(() => {
    const title = tabTitle(page);
    let before = document.title;
    // The page's own title can arrive after this one. It waits until this part is gone.
    const hold = () => { if (document.title !== title) { before = document.title; document.title = title; } };
    hold();
    const watch = new MutationObserver(hold);
    watch.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => { watch.disconnect(); if (document.title === title) document.title = before; };
  }, [page]);
  return null;
}

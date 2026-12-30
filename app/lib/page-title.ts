export const appName = 'Neander Time Tracking';
/** What the browser tab says: the page first, then the app. */
export const tabTitle = (page: string) => page === appName ? appName : `${page} · ${appName}`;
export const titled = (page: string) => ({ title: { absolute: tabTitle(page) } });

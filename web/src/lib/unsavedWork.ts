import { useModelStore } from "../store/modelStore";
export const hasUnsavedWork = () => useModelStore.getState().hasStarted;
export const markSaved = (_state: unknown) => undefined;
export const confirmDiscard = (q: string) => !hasUnsavedWork() || window.confirm(q);
export const confirmLeave = confirmDiscard;
export const stayOnPage = () => undefined;
export const guardUnsavedWork = () => () => undefined;

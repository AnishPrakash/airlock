// MV3 service worker. Only active when loaded as a Chrome extension.
/// <reference types="chrome" />

const MENU_ID = 'airlock-ask-selection';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Ask Airlock about this (private)',
    contexts: ['selection'],
  });
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  // Open first (must happen synchronously inside the user gesture), then hand over the text.
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  chrome.storage.session.set({ airlockIncoming: { text: info.selectionText ?? '', at: Date.now() } });
});

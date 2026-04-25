'use strict';

browser.browserAction.onClicked.addListener(async (tab) => {
    try {
        const response = await browser.tabs.sendMessage(tab.id, { type: 'COPY_TICKET' });
        if (response && response.ok) {
            badge(tab.id, 'OK', '#238636');
        } else {
            badge(tab.id, '!', '#da3633');
        }
    } catch (e) {
        // Content script not present - not a JIRA page or still loading
        badge(tab.id, '!', '#da3633');
    }
});

function badge(tabId, text, color) {
    browser.browserAction.setBadgeText({ text, tabId });
    browser.browserAction.setBadgeBackgroundColor({ color, tabId });
    setTimeout(() => browser.browserAction.setBadgeText({ text: '', tabId }), 2500);
}


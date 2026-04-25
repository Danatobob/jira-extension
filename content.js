(function () {
    'use strict';

    // -------------------------------------------------------------------------
    // Selectors - multiple fallbacks per field for JIRA Cloud DOM variations
    // -------------------------------------------------------------------------
    var SEL = {
        title: [
            '[data-testid="issue.views.issue-base.foundation.summary.heading"]',
            'h1[data-testid*="summary"]',
            'h1'
        ],
        status: [
            '[data-testid*="status-field-wrapper"] button',
            '[data-testid*="status"] button'
        ],
        priority: [
            '[data-testid*="priority"] img',
            '[data-testid*="priority-field"]'
        ],
        assignee: [
            '[data-testid*="assignee-field"]'
        ],
        reporter: [
            '[data-testid*="reporter-field"]'
        ],
        description: [
            '[data-testid*="description"] .ak-renderer-document',
            '[data-testid*="description"]'
        ]
    };

    var SKIP_FIELDS = ['assignee', 'reporter', 'status', 'priority', 'description', 'summary', 'title', 'environment'];

    // -------------------------------------------------------------------------
    // Anonymizer - replaces real names with user1, user2, ... consistently
    // -------------------------------------------------------------------------

    // Holds the active anonymizer during a single extraction run so that
    // extractPanelText can anonymize @mentions without needing it passed through
    // every call in the chain.
    var currentAnon = null;

    function makeAnonymizer() {
        var map = {};
        var counter = 0;

        return function (name) {
            if (!name || !name.trim()) return '';
            var key = name.trim().toLowerCase();
            if (!map[key]) {
                counter += 1;
                map[key] = 'user' + counter;
            }
            return map[key];
        };
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------
    function getText(selectorList) {
        for (var i = 0; i < selectorList.length; i++) {
            var el = document.querySelector(selectorList[i]);
            if (el) {
                var t = el.textContent.trim();
                if (t) return t;
            }
        }
        return '';
    }

    function getTicketId() {
        var m = location.href.match(/\/browse\/([A-Z]+-\d+)/i)
             || location.href.match(/\/issue\/([A-Z]+-\d+)/i);
        return m ? m[1].toUpperCase() : '';
    }

    function delay(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    // -------------------------------------------------------------------------
    // List numbering helpers
    // CSS-generated counters never appear in textContent, so we reconstruct them.
    // JIRA ordered-list counter styles by nesting depth (matches Atlassian renderer):
    //   0 -> decimal (1, 2, 3)
    //   1 -> lower-alpha (a, b, c)
    //   2 -> lower-roman (i, ii, iii)
    //   3 -> upper-alpha (A, B, C)  then cycles
    // -------------------------------------------------------------------------
    function intToAlpha(n) {
        var result = '';
        while (n > 0) {
            result = String.fromCharCode(96 + (n % 26 || 26)) + result;
            n = Math.floor((n - 1) / 26);
        }
        return result;
    }

    function intToRoman(n) {
        var vals = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
        var syms = ['m', 'cm', 'd', 'cd', 'c', 'xc', 'l', 'xl', 'x', 'ix', 'v', 'iv', 'i'];
        var result = '';
        for (var i = 0; i < vals.length; i++) {
            while (n >= vals[i]) { result += syms[i]; n -= vals[i]; }
        }
        return result;
    }

    function buildListPrefix(index, depth, isOrdered) {
        var indent = '  '.repeat(depth);
        if (!isOrdered) return indent + '- ';
        // JIRA Atlassian renderer cycles through exactly 3 styles:
        //   0 -> decimal (1.)  1 -> lower-alpha (a.)  2 -> lower-roman (i.)
        //   3 -> decimal again, etc.
        var styles = ['decimal', 'lower-alpha', 'lower-roman'];
        var style = styles[depth % styles.length];
        var n = index + 1;
        var counter;
        if (style === 'decimal')          counter = n + '.';
        else if (style === 'lower-alpha') counter = intToAlpha(n) + '.';
        else                              counter = intToRoman(n) + '.';
        return indent + counter + ' ';
    }

    // Extracts readable text from an element while preserving checkbox state.
    // This is important for QA Checklists where [x]/[ ] state matters.
    function extractPanelText(el) {
        if (!el) return '';
        var clone = el.cloneNode(true);

        // Anonymize @mentions - name lives in aria-label on the trigger element
        clone.querySelectorAll('[data-testid="mention-with-profilecard-trigger"]').forEach(function (mention) {
            var name = mention.getAttribute('aria-label')
                    || mention.textContent.replace(/^@/, '').trim();
            var token = currentAnon ? ('@' + currentAnon(name)) : '@user';
            mention.parentNode.replaceChild(document.createTextNode(token), mention);
        });

        // Replace checkbox inputs with text markers
        clone.querySelectorAll('input[type="checkbox"]').forEach(function (cb) {
            var marker = document.createTextNode(cb.checked ? '[x] ' : '[ ] ');
            cb.parentNode.replaceChild(marker, cb);
        });

        // Handle Atlassian task list items that use data-checked attribute
        clone.querySelectorAll('[data-checked]').forEach(function (li) {
            var checked = li.getAttribute('data-checked') === 'true';
            li.insertBefore(document.createTextNode(checked ? '[x] ' : '[ ] '), li.firstChild);
        });

        // Replace strike-through elements with ~~text~~ markdown notation.
        // Edit mode:     <s data-prosemirror-mark-name="strike">
        // Readonly mode: <span data-renderer-mark="true" style="text-decoration: line-through;">
        clone.querySelectorAll('s, del, [data-prosemirror-mark-name="strike"], [data-renderer-mark="true"][style*="line-through"]').forEach(function (strikeEl) {
            var text = strikeEl.textContent;
            strikeEl.parentNode.replaceChild(document.createTextNode('~~' + text + '~~'), strikeEl);
        });

        // Inject list counter/bullet prefixes - CSS counters are invisible to textContent
        clone.querySelectorAll('li').forEach(function (li) {
            var parentList = li.parentElement;
            var isOrdered = parentList && parentList.tagName.toLowerCase() === 'ol';

            // Prefer data-indent-level (JIRA sets this explicitly on every ol/ul).
            // It is 1-indexed, so depth = indentLevel - 1.
            // Fall back to counting ancestor ol/ul nodes for other sites.
            var depth = 0;
            if (parentList) {
                var indentLevel = parseInt(parentList.getAttribute('data-indent-level') || '', 10);
                if (!isNaN(indentLevel) && indentLevel > 0) {
                    depth = indentLevel - 1;
                } else {
                    var ancestor = parentList.parentElement;
                    while (ancestor) {
                        if (ancestor.tagName && (ancestor.tagName.toLowerCase() === 'ol' || ancestor.tagName.toLowerCase() === 'ul')) {
                            depth++;
                        }
                        ancestor = ancestor.parentElement;
                    }
                }
            }

            var siblings = parentList
                ? Array.prototype.slice.call(parentList.children).filter(function (c) { return c.tagName.toLowerCase() === 'li'; })
                : [];
            var index = siblings.indexOf(li);

            li.insertBefore(document.createTextNode(buildListPrefix(index, depth, isOrdered)), li.firstChild);
        });

        // Insert newlines after block elements for readable plain text
        clone.querySelectorAll('li, p, br, h1, h2, h3, h4, tr').forEach(function (node) {
            node.insertAdjacentText('afterend', '\n');
        });

        return clone.textContent.replace(/\n{3,}/g, '\n\n').trim();
    }

    // -------------------------------------------------------------------------
    // Field extractors
    // -------------------------------------------------------------------------
    function extractMainFields() {
        var priorityImg = document.querySelector('[data-testid*="priority"] img');
        var priority = (priorityImg && priorityImg.alt) ? priorityImg.alt : getText(SEL.priority);

        var descEl = document.querySelector(SEL.description[0])
                  || document.querySelector(SEL.description[1]);

        return {
            title:       getText(SEL.title),
            status:      getText(SEL.status),
            priority:    priority,
            assignee:    getText(SEL.assignee),
            reporter:    getText(SEL.reporter),
            description: extractPanelText(descEl)
        };
    }

    // Extracts all rich-text custom field sections from a single tab panel.
    // Each section has a label (data-testid*="fieldId.label") and content
    // (data-testid^="issue.views.field.rich-text.fieldId" > .ak-renderer-document).
    // Returns { "Section Name": "text content", ... }
    function extractTabContent(panelEl) {
        var sections = {};
        var richTextEls = panelEl.querySelectorAll('[data-testid^="issue.views.field.rich-text."]');

        richTextEls.forEach(function (fieldEl) {
            var testid  = fieldEl.getAttribute('data-testid');
            var fieldId = testid.split('.').pop();

            // Label element lives alongside the content wrapper - check within panel first,
            // then fall back to the whole document (label may be outside the panel element).
            var labelEl = panelEl.querySelector('[data-testid*="' + fieldId + '.label"]')
                       || document.querySelector('[data-testid*="' + fieldId + '.label"]');

            var name  = labelEl ? labelEl.textContent.trim() : fieldId;

            if (SKIP_FIELDS.indexOf(fieldId) !== -1) return;

            // Empty fields show an "Add text" placeholder that lives outside
            // .ak-renderer-document. Only fields with actual content render that
            // element, so if it's absent we can safely skip the section.
            var docEl = fieldEl.querySelector('.ak-renderer-document');
            if (!docEl) return;

            var text = extractPanelText(docEl);

            if (name && text) sections[name] = text;
        });

        // Also capture plain-text internal fields (e.g. Dev Notes) which use a
        // different element type: data-testid="issue-internal-fields.text-area.text-content-area".
        // These have no data-testid on their label, so we derive the name from
        // the nearest button[aria-label*=", edit"] ancestor (e.g. "Edit Dev Notes, edit" -> "Dev Notes").
        var textAreaEls = panelEl.querySelectorAll('[data-testid="issue-internal-fields.text-area.text-content-area"]');
        textAreaEls.forEach(function (textAreaEl) {
            var text = textAreaEl.textContent.trim();
            if (!text) return;

            // Walk up from the text element to find the co-located edit button
            var container = textAreaEl.parentElement;
            var btn = null;
            while (container && container !== panelEl) {
                btn = container.querySelector('button[aria-label*=", edit"]');
                if (btn) break;
                container = container.parentElement;
            }

            var name = '';
            if (btn) {
                name = (btn.getAttribute('aria-label') || '')
                    .replace(/,\s*edit$/i, '')
                    .replace(/^(add|edit)\s+/i, '')
                    .trim();
            }

            if (name && text && SKIP_FIELDS.indexOf(name.toLowerCase()) === -1) {
                sections[name] = text;
            }
        });

        return sections;
    }

    // Clicks through each tab (General, Impact Analysis, QA Checklist, ...) and
    // extracts the rich-text sections within each panel.
    // Returns { "General": { "Description": "...", ... }, "Impact Analysis": { ... }, ... }
    //
    // JIRA renders two identical tablists (spotlight + regular). We use the one
    // whose aria-controls values do NOT contain "spotlight" to avoid duplicates.
    function extractTabs() {
        var allTabLists = Array.prototype.slice.call(document.querySelectorAll('[role="tablist"]'));

        var targetTablist = null;
        for (var i = 0; i < allTabLists.length; i++) {
            var firstTab = allTabLists[i].querySelector('[role="tab"]');
            if (firstTab) {
                var controls = firstTab.getAttribute('aria-controls') || '';
                if (controls.indexOf('spotlight') === -1) {
                    targetTablist = allTabLists[i];
                    break;
                }
            }
        }
        if (!targetTablist && allTabLists.length > 0) targetTablist = allTabLists[0];
        if (!targetTablist) return Promise.resolve({});

        var result  = {};
        var tabEls  = Array.prototype.slice.call(targetTablist.querySelectorAll('[role="tab"]'));
        var origActive = null;
        for (var j = 0; j < tabEls.length; j++) {
            if (tabEls[j].getAttribute('aria-selected') === 'true') {
                origActive = tabEls[j];
                break;
            }
        }

        return tabEls.reduce(function (chain, tab) {
            return chain.then(function () {
                var tabName = tab.textContent.trim();
                if (!tabName || tabName.length > 80) return;

                var needsClick  = tab.getAttribute('aria-selected') !== 'true';
                var waitPromise = needsClick ? (tab.click(), delay(800)) : Promise.resolve();

                return waitPromise.then(function () {
                    var panelId = tab.getAttribute('aria-controls');
                    var panelEl = panelId ? document.getElementById(panelId) : null;

                    // Fallback: find the currently visible tabpanel
                    if (!panelEl) {
                        panelEl = document.querySelector('[role="tabpanel"]:not([hidden])');
                    }

                    if (panelEl) {
                        var sections = extractTabContent(panelEl);
                        if (Object.keys(sections).length) result[tabName] = sections;
                    }
                });
            });
        }, Promise.resolve()).then(function () {
            if (origActive && origActive.getAttribute('aria-selected') !== 'true') {
                origActive.click();
                return delay(300);
            }
        }).then(function () {
            return result;
        });
    }


    // -------------------------------------------------------------------------
    // Markdown serializer
    // -------------------------------------------------------------------------
    function toMarkdown(data) {
        var lines = [];

        lines.push('<ticket>');
        lines.push('');
        lines.push('# ' + data.id + ': ' + (data.title || ''));

        if (data.description) {
            lines.push('');
            lines.push('## Description');
            lines.push('');
            lines.push(data.description);
        }

        if (data.tabs) {
            Object.keys(data.tabs).forEach(function (tabName) {
                lines.push('');
                lines.push('## ' + tabName);

                var sections = data.tabs[tabName];
                Object.keys(sections).forEach(function (sectionName) {
                    lines.push('');
                    lines.push('### ' + sectionName);
                    lines.push('');
                    lines.push(sections[sectionName]);
                });
            });
        }

        return lines.join('\n') + '\n\n</ticket>';
    }

    // -------------------------------------------------------------------------
    // Clipboard
    // -------------------------------------------------------------------------
    function copyToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text)
                .then(function () { return true; })
                .catch(function () { return execCommandCopy(text); });
        }
        return Promise.resolve(execCommandCopy(text));
    }

    function execCommandCopy(text) {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
    }

    // -------------------------------------------------------------------------
    // Toast notification shown inside the JIRA page
    // -------------------------------------------------------------------------
    function showToast(message, isError) {
        var prev = document.getElementById('__jira-extractor-toast__');
        if (prev) prev.remove();

        var el = document.createElement('div');
        el.id = '__jira-extractor-toast__';
        el.textContent = message;

        var styles = {
            position:     'fixed',
            bottom:       '24px',
            right:        '24px',
            zIndex:       '2147483647',
            padding:      '10px 18px',
            borderRadius: '6px',
            fontFamily:   '-apple-system, BlinkMacSystemFont, Segoe UI, sans-serif',
            fontSize:     '13px',
            fontWeight:   '500',
            color:        '#fff',
            background:   isError ? '#da3633' : '#238636',
            boxShadow:    '0 4px 16px rgba(0,0,0,0.35)',
            transition:   'opacity 0.3s'
        };

        Object.keys(styles).forEach(function (k) { el.style[k] = styles[k]; });
        document.body.appendChild(el);

        setTimeout(function () {
            el.style.opacity = '0';
            setTimeout(function () { el.remove(); }, 300);
        }, 2500);
    }

    // -------------------------------------------------------------------------
    // Main orchestration
    // -------------------------------------------------------------------------
    function extractAndCopy() {
        var id = getTicketId();
        if (!id) {
            showToast('Not a JIRA ticket page.', true);
            return Promise.resolve({ ok: false, error: 'Not a JIRA ticket page' });
        }

        var main = extractMainFields();
        var anon = makeAnonymizer();
        currentAnon = anon;

        return extractTabs().then(function (tabs) {
            var data = {
                id:          id,
                title:       main.title       || null,
                description: main.description || null,
                tabs:        Object.keys(tabs).length ? tabs : null
            };

            return copyToClipboard(toMarkdown(data)).then(function () {
                var preview = (main.title || '').substring(0, 50);
                showToast('Copied: [' + id + '] ' + preview);
                return { ok: true };
            });
        }).catch(function (e) {
            showToast('Extraction failed: ' + e.message, true);
            return { ok: false, error: e.message };
        }).then(function (result) {
            currentAnon = null;
            return result;
        });
    }

    // -------------------------------------------------------------------------
    // Message listener - triggered by background.js on icon click
    // -------------------------------------------------------------------------
    browser.runtime.onMessage.addListener(function (message) {
        if (message.type === 'COPY_TICKET') {
            return extractAndCopy();
        }
    });

}());




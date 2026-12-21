'use strict';
/**
 * Linux shim for windows-focus-assist.
 * App contract (main.js FocusAttractorManager._isFocusAssistOn, only when isWin10OrAbove):
 *   const { getFocusAssist } = require('windows-focus-assist');
 *   !['NOT_SUPPORTED','FAILED','OFF'].includes(getFocusAssist().name)
 * Vendor also exports isPriority(appUserModelId). Both report NOT_SUPPORTED here,
 * so focus assist is treated as off. Fresh objects are returned so callers can't
 * mutate shared state.
 */
const NOT_SUPPORTED = Object.freeze({ value: -2, name: 'NOT_SUPPORTED' });

function getFocusAssist() {
  return { value: NOT_SUPPORTED.value, name: NOT_SUPPORTED.name };
}

// eslint-disable-next-line no-unused-vars
function isPriority(appUserModelId) {
  return { value: NOT_SUPPORTED.value, name: NOT_SUPPORTED.name };
}

module.exports = { getFocusAssist, isPriority };

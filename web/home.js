// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// The settings page used to be the site's root page. Old links with a settings query (?demo, ?dev, ?calib, ?hid)
// are forwarded to its new place; other queries (e.g. ?utm_*, ?fbclid=*) stay on the home page.
const q = new URLSearchParams(location.search);
if (['demo', 'dev', 'calib', 'hid'].some((k) => q.has(k))) location.replace('settings/' + location.search + location.hash);

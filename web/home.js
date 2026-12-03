// SPDX-FileCopyrightText: 2026 kakitane
//
// SPDX-License-Identifier: Apache-2.0

// The settings page used to be the site's root page. Old links with a query (?demo, ?dev, ?calib) are
// forwarded to its new place; the home page itself takes no query.
if (location.search) location.replace('settings/' + location.search + location.hash);

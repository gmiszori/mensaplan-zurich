# Mensaplan Zürich

What's for lunch? Mensaplan Zürich shows the menus of the ETH, UZH and other canteens in the city
(and ETH Basel) on one page, with prices, photos and allergens. It is free, works on any phone and
needs no account. It started as *UniEats* at VISCon Hackathon 2026 (team VISard Lizards) and was
then rewritten from scratch. The code was written with AI under my direction.

[![Open mensa.miszori.dev](https://img.shields.io/badge/open-mensa.miszori.dev-19c37d?style=for-the-badge)](https://mensa.miszori.dev)

![Opening a dish, searching for high protein, starring a canteen so it moves to the top, then picking another day in the calendar](docs/images/demo.gif)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Go](https://img.shields.io/badge/server-Go-00ADD8)
![Docker](https://img.shields.io/badge/runs%20in-Docker-2496ED)

## Features

- **Every menu on one page.** 34 canteens from ETH Zurich and the ZFV (UZH and others), with the
  prices for students, staff and external guests.
- **All about a dish.** Tap it for a large photo, the ingredients, the allergens and the nutrition
  values.
- **Only what you eat.** Show only vegetarian or vegan dishes, hide your allergens, and set a budget.
- **Smart search.** Type what you feel like: "noodles", "high protein", "under 8 francs" or "pizza
  tomorrow".
- **Smart sorting.** Pick what matters to you, such as protein, price or calories, and the best dishes
  come first. The canteens you usually go to move up on their own.
- **Your canteens first.** Star your favourites, sort by distance, or show only your campuses. Star
  a dish, and it is marked whenever it is on a menu; the settings say when it is next served.
- **Any day, lunch or dinner.** Look up to three weeks ahead. Once the lunches you'd see are over, the
  page switches to dinner on its own.
- **Works offline.** The menus are saved on your phone, photos included. You can add the page to your
  home screen like an app.
- **German and English, light and dark.** The language follows your browser until you pick one.

**Your privacy:** there is no account and there are no cookies. Your settings, starred dishes and
location stay in your browser (a sync chain keeps a copy on the server, encrypted with a key only
your devices have). Visits are counted without cookies, and the page may send one
anonymous report a day about the settings in use: whether you filter by diet or hide allergens, for
example, but never which allergens or dishes you picked. It also says roughly how often you used a
few features since the last report (opened a canteen's week, shared a dish, ...), never which
canteen or dish, whether you use a phone or a computer, and where in the site's code an error
happened, if one did, never what it said.
You can turn the report off in the settings.

## Why Mensaplan Zürich

The most complete and the fastest way to see what's for lunch in Zürich, on any phone, with no
app to install.

| | **This** | Official sites<br>([ETH](https://ethz.ch/de/campus/erleben/gastronomie-und-einkaufen/gastronomie/menueplaene.html), [UZH](https://www.mensa.uzh.ch/)) | [ETH Mensa](https://apps.apple.com/app/id1613899399) | [MensaZH](https://github.com/fflopsi/mensa-zh) | [Zmittag](https://lukasaxelsen.github.io/eth-uzh-zmittag/) | [Ask Claude](https://claude.ai) |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| ETH and UZH together | ✅ | ❌ | ✅ | ✅ | ✅ | ✅² |
| Favourite canteens on top | ✅ | ❌ | ❌¹ | ✅ | ❌ | ✅² |
| Starred dishes, marked on any day | ✅ | ❌ | ❌ | ❌ | ❌ | ✅² |
| Vegetarian or vegan only | ✅ | ✅³ | ❌ | ✅ | ❌ | ✅² |
| Hide your allergens | ✅ | ✅⁴ | ✅ | ❌ | ❌ | ✅² |
| Nutrition values | ✅ | ✅ | ❌ | ✅ | ✅ | ✅² |
| Budget limit for your price group | ✅ | ❌ | ❌ | ❌ | ❌ | ✅² |
| Nearest canteen first | ✅ | ❌ | ❌ | ❌ | ❌ | ✅² |
| Works offline | ✅⁵ | ❌ | ✅ | ✅ | ❌ | ❌ |
| Exact menus, straight from the source | ✅ | ✅ | ✅ | ✅ | ✅ | ❌⁶ |
| No install, any phone | ✅ | ✅ | ❌ | ❌ | ✅ | ❌⁷ |

¹ It moves the canteens you open most to the top on its own.\
² Only if you ask for it.\
³ Only on UZH's menu pages, one canteen at a time.\
⁴ Only on UZH's menu pages, one canteen at a time, and only gluten and lactose.\
⁵ All the menus are saved, up to three weeks ahead, photos included.\
⁶ A language model can skip or misread a dish.\
⁷ It needs a Claude account.

Compared in December 2026.

## Feedback and contributing

I love feedback! Found a bug, or have an idea that would help other students too?
[Open an issue](https://github.com/gmiszori/mensaplan-zurich/issues/new) or write to
[mensa@miszori.dev](mailto:mensa@miszori.dev). Every message gets an answer.

Is a dish, a price or a photo wrong or missing? Those come from the canteens, so please tell them:
this site shows the menus exactly as the canteens publish them.

Even better, fix something that bothers many people. [CONTRIBUTING.md](CONTRIBUTING.md) shows how to
start, for example by adding a canteen, which needs no programming.

## For developers

Mensaplan Zürich is one small Go program without a database. With Go 1.27 or newer, start it with:

```bash
go run .
```

Open http://localhost:8080. The first start fetches all menus, which takes about a minute.

- [CONTRIBUTING.md](CONTRIBUTING.md): run it locally, test it and open a pull request
- [How it works](docs/how-it-works.md): where the menus come from, the directories and the routes
- [Deploying](docs/deploying.md): run your own copy, its configuration, releases and the admin page
- [Security](docs/security.md): what protects the site and its visitors

## License

[MIT](LICENSE)

# SafeTrain Athletics beta

Help, bug reports and feedback for the SafeTrain Athletics closed beta. SafeTrain is a training and injury-prevention app for athletes, coaches, athletic trainers and solo lifters.

**This page is public.** Use a nickname and leave out names, emails, ages, injuries and other health details. Your SafeTrain data is never posted here, and the bot can't see it.

## Get help or give feedback

- [Ask a question](../../issues/new?template=1-question.yml): how to use SafeTrain, or a training question
- [Report a problem](../../issues/new?template=2-bug.yml): something isn't working
- [Share feedback](../../issues/new?template=3-feedback.yml): what works and what should change

A bot answers within a minute or two from SafeTrain's guide and research notes. Reply on your issue to keep going. Anything it can't answer goes to Noah, the developer. You need a free GitHub account to post.

**Something hurts or an emergency?** Use "Something hurts" in SafeTrain so your athletic trainer sees it. For emergencies, call emergency services.

## Joining the beta

The beta is invite only. Coaches and athletic trainers can ask to invite their teams from SafeTrain (Team tools › Invite your team).

## How the bot works

- `bot/bot.js` replies to new issues and to the author's follow-ups (up to 5 replies per issue), by posting the best-matching sections of the notes in `knowledge/` (no AI; GitHub retired its free models in July 2026). Setting `BOT_USE_MODEL=1` turns the old AI path back on if a model endpoint is added later. Adding the `human-handling` label silences it on that issue.
- `bot/digest.js` runs every Monday: it saves every issue as a row in `data/feedback.csv`, totals in `data/summary.json`, and posts a "Beta digest" issue.
- If the free daily limit runs out, the bot says so and labels the issue `needs-human`.
- Run the tests with `npm test`.

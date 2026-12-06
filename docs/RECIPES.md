# Recipes

## Add a recipe from a website
1. Meals > Recipes > **+** > **From a website**.
2. Paste the address of a recipe page (the Paste button fills it from your clipboard) and tap **Import**. Trolley reads the page; this takes a few seconds.
3. The recipe editor opens with the title, times, serves, ingredients, method, notes, nutrition, categories, photo and source link filled in. Nothing is saved yet: check it over, change anything, then tap **Save**. Going back discards it.

Notes:
- Ingredient and method groups ("For the sauce") become `#` headings. Sites using WP Recipe Maker (for example RecipeTin Eats) keep their groups exactly; other sites keep whatever groups they publish.
- If you already saved a recipe from the same address you are asked to **Open existing** or **Import anyway**.
- Pages with no machine-readable recipe are read by the same AI used for suggestions; if that cannot find a recipe either, you see "We couldn't find a recipe on that page".
- Some sites block automated reading ("That website blocked us from reading the page"). Trolley identifies itself honestly as `TrolleyRecipeImporter` and does not pretend to be a browser, so those sites cannot be imported; type the recipe in or use Mela.
- Limit: 30 imports per day for the household. The photo is fetched through Trolley only for half an hour after the import, resized on your phone and uploaded when you save; photos over about 4 MB are skipped.
- Only public web pages are read; addresses inside private networks are refused. Decision D-133; API in docs/api.md.

## Import from Mela

1. In Mela, select the recipes you want, then Share > Export, and save the file to Files (a `.melarecipes` file for many recipes, or a `.melarecipe` for one).
2. In Trolley, open Settings > Recipes > **Import recipes from Mela**.
3. Pick the file. Trolley lists what it found; recipes already in Trolley are marked "Already in Trolley - will skip". Untick any you do not want, then tap Import.
4. Wait for "Importing 12 of 40..." to finish (you can Cancel; recipes already imported stay). The summary shows how many were imported, skipped as duplicates and failed, with reasons.

Notes:
- Imports are safe to repeat: recipes are matched on their Mela id, then on exact title and link.
- Only the first photo of each recipe is kept. Times such as "15" become "15 min" and a yield of "10" becomes "Serves 10".
- Text longer than Trolley allows is shortened (the summary says which recipes). Trolley holds up to 500 recipes.

## Meal planner (Stage 6)
Recipes tab > **Plan** shows a Monday-Sunday week (prev/next, "This week", today highlighted). Each day lists Breakfast, Lunch, Dinner and Other; empty meals are small "+ Breakfast" style buttons.
- **Add:** tap a "+" (or the calendar icon on a recipe page, "Add to plan"). Pick the day and meal (Breakfast, Lunch, Dinner or None), then a recipe (favourites first, searchable) or "Other" for free text such as "Leftovers" or "Eat out", with an optional note.
- **Change:** tap an entry to open the recipe, move it to another day or meal, or delete it (Undo for 8 seconds). If a recipe is deleted, its entries stay and read "Recipe deleted".
- **Shop:** "Add this week's ingredients" (or the list icon on a day) opens one review sheet grouped by recipe. Pantry items start unticked, the same product in two recipes is combined, pick the list (this week's by default), and one Undo takes it all back.
- A day holds up to 20 entries. The plan is shared by the household and needs a connection. Decisions D-117 to D-121; API in docs/api.md.

### Recurring meals
Recipes > Plan > **Recurring meals** (pushed screen, back button) lists repeating meals by weekday, e.g. "Every Friday · Dinner" or "Every 2nd Thursday · Dinner (next 3 Dec)".
- **Add/edit:** pick a recipe or "Something else", meal, weekday, how often (every 1-4 weeks), the start date (the first one; fortnights are counted from it), an optional end date and note. Pause keeps a meal but hides it. Delete asks first. Up to 30 per household.
- **On the plan:** recurring meals show with a small repeat icon. Tap one to open the recipe, **Skip this week** (Undo in the toast), **Change this week only** (skips it and adds a normal entry you can edit) or **Edit recurring meal**.
- **Make this recurring:** in any normal entry's sheet, prefilled from its day, meal and recipe.
- "Add ingredients for these 7 days" includes recurring meals (not skipped ones). Decisions D-124 to D-128.

### Calendar feed (see your plan in your phone's calendar)
Settings > **Calendar feed** > **Create calendar link**. Meals from two weeks ago to eight weeks ahead (including recurring ones, minus skipped days) appear in a calendar called **Trolley meals**: breakfast 7am, lunch 12pm and dinner 6pm for an hour each (Sydney time, so AEDT in summer and AEST in winter), and entries with no meal as all-day. Recipe events link back to the recipe.
- **iPhone:** tap **Add to iPhone Calendar** on the page, or Settings > Calendar > Accounts > Add Account > Other > Add Subscribed Calendar, and paste the `webcal://` link.
- **Google Calendar:** on a computer, Other calendars **+** > **From URL**, paste the `https://` link. Google can take hours to refresh.
- The link is shown only once. Anyone with it can see your plan, so don't share it. **Regenerate** makes a new link (the old one stops working); **Turn off** deletes it. Calendar apps refresh on their own schedule (about hourly at best). Decisions D-129 to D-131.

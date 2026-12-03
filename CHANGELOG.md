# What's new in All-In-One

<!--
How to use this file:
- Write notes for the next release under "## Unreleased" while you work.
- When you release, rename that heading to the new version (e.g. "## 1.0.7") and bump
  "version" in package.json to match. The app shows every "## x.y.z" section up to its
  own version; "Unreleased" is never shown.
- Write for users: what they can now do, or what works better. Not file names or code.
-->

## 1.2.14
- Interviews of the last 7 days follow your calendar on Teamwork like upcoming ones: one you add there is added, one you change is changed, and one you delete is deleted from Teamwork too (older past interviews are kept as they are). Callers aren't alerted about a removed interview that is already over.
- **Copy interview info** on an event: role, company, start and end (UTC), time zone (Eastern by default), interviewer, their role (Recruiter by default), contact, source (Jobright by default) and notes (your own note on the event, text only), in your tracker's format. Check and correct them in the preview, then Copy. With a free Groq key (Settings → Interview info), role and company are read from the invitation when Teamwork doesn't have them. The interviewer and contact are the invitation's guests, comma-separated, without you and without anyone who declined. **Ctrl+Shift+C** on an open event opens it; pressed again (or Ctrl+Enter), it copies. Change or turn off the shortcut in Settings → Interview info.

## 1.2.13
- Teamwork holds what you share: turning a calendar off for Teamwork (or making a local calendar private, or deleting it) removes all of its interviews there, past ones too, and they no longer show twice here.
- Interviews assigned to you from someone else's calendar remind you and open from notifications again, also without the Team view.
- A status, Important mark or note on an interview is the same under **Assigned to me** and on the Team calendars (ones set on Assigned to me before move over).
- A new local event no longer shows twice for a moment while Teamwork takes it in.
- A Google (or other) link or a Proton calendar that suddenly comes back with no events no longer empties the calendar, here or on Teamwork: the last events are kept, with a warning, unless it is still empty on a sync 30 minutes later or more.
- Proton calendars go to Teamwork by the account's label (**Work**, or **Work · Interviews** when the account has several calendars), instead of all being **My calendar**. Calendars already sent are renamed there too, and renaming a calendar or Proton account here renames it on Teamwork.

## 1.2.12
- **Personal | Team.** Personal (was Mine) shows your own calendars, your local calendars and **Teamwork · Assigned to me**. Team shows the whole team's interviews, in two ways:
  - **Caller** (the default): one calendar per caller and **Unassigned**, with how many calls each has. **Only** on a caller shows just their interviews, each in the color of the member whose app it came from.
  - **From**: one calendar per member, with every interview that came from their app and who takes it.
- Who sees Team is a Teamwork permission (**Team view in the desktop app**), on for everyone unless the admin turns it off. Without it, only Personal shows.
- **More local calendars.** Add them under **Local calendars** (Add) in the sidebar: each is either **shared with the team** (its events go to Teamwork as interviews) or **only me** (its events stay on this computer). Pick the calendar when you create an event; edit, recolor or delete a calendar from its row.
- A status, Important mark or note on a team interview is the same in Caller and From.

## 1.2.11
- **Team** shows all of your interviews again on your team calendar (1.2.10 left out the ones from your own calendars). **Mine** shows your own calendars and **Teamwork · Assigned to me** (only interviews from other members' calendars).
- Turning a calendar (or Local events) off on the Teamwork page deletes its upcoming interviews from Teamwork, as deleting an event does. Interviews left behind by calendars turned off earlier are removed too, so nothing shows twice.

## 1.2.10
- The **Sync** button next to the Teamwork calendars now asks every connected app to send Teamwork its current calendars (from the copy it has, nothing is downloaded again); Teamwork updates the interviews and every connected app reloads them, so all show the same.
- Your own events no longer show twice: an interview made from one of your events (local events too) shows only as that event, with its Teamwork details, not again on your team calendar.
- An event deleted from a member's calendar is now deleted from Teamwork and the team calendars too, instead of staying as cancelled.
- Team calendars are just **Ann · Caller**, with the member's picture (set on the website under Account).
- A company and role can be **removed** from an interview (Remove, next to them). **None of these** on the job link suggestions is remembered: they aren't offered again for that interview.
- In the Team view's Day board, **Ctrl + mouse wheel** changes the hour height, as in the calendar.
- A Proton account with a single calendar shows as one calendar named after the account, like a Google calendar.

## 1.2.9
- **No more profiles in the app.** Every event of your calendars goes to Teamwork as an interview, and your local events too. Each calendar has a **Send to Teamwork** switch on the Teamwork page (on unless you turn it off). Choosing a profile per calendar, or per event, is gone.
- New interviews go to **you** if you are a caller; otherwise they wait **unassigned**. Interviews from calendars sent before this version get the same rule once; one already given to another caller keeps that caller.
- **Team** shows one calendar per member of the workspace, named with their role (**Teamwork · Ann · Caller**), holding the interviews from their calendars. The Callers | Bidders switch is gone.
- **Mine** shows your own calendars and **Teamwork · Assigned to me** (interviews from other members' calendars that are assigned to you).
- Busy time is no longer sent: every event is an interview now.
- Owners and the admin have a **Sync** button next to the Teamwork calendars in the sidebar: it reloads the interviews from Teamwork into this app at once. Nobody's calendars are synced or sent.

## 1.2.8
- Owners' **Bidders** view shows every bidder, each with a calendar even with nothing on it (an empty one means that bidder brought nothing in). Interviews are still on the calendar of whoever brought them in.
- The workspace's admin can make every connected app sync with Teamwork at once (website → Settings → **Desktop apps** → **Sync all apps**). Each app reloads interviews and busy time, sends what's waiting, and sends again any shared calendar, picked event or busy time Teamwork doesn't have the latest of. Apps that aren't running do the same when they next connect.
- **Availability** (next to Today) writes your free times as a message to send: for you, one caller, or any caller (when at least one is free). Pick the days, the hours, the recruiter's time zone (times are converted for you), the slot length (long free time becomes 2-hour slots with breaks, e.g. 9–11 AM, 1–3 PM), the shortest slot, a buffer around meetings and how many slots per day; take out any slot; then copy. The message's wording is yours to change under **Message format**, and is remembered.

## 1.2.7
- **Mine** now also shows the Teamwork interviews assigned to you from other members' calendars, on a **Teamwork · Assigned to me** calendar in your color, with **Who joins** on each. Interviews from your own calendars were already there on your own events. **Team** still has every interview on the caller calendars, so nothing shows twice.

## 1.2.6
- **Mine | Team** at the top of the sidebar, under Calendars, once you're connected to Teamwork. **Mine** shows your own calendars and local events, in their colors. **Team** shows only the Teamwork calendars (callers, or bidders, or an overview's groups), and in the Day view the team's board. The Day view's Personal / Team buttons are the same switch.
- Picking calendars is quicker. **All** and **None** show or hide every calendar in view at once, and **Only** on a calendar (when you point at it) shows just that one. Click **All** to see them all again.
- Local events can be shared with a Teamwork profile like any other event: open one and pick the profile under **Teamwork**. Its interview then shows **Who joins** on it, and changing or deleting the local event updates Teamwork. Local events you don't share now count as busy time, as your other calendars do.
- The Teamwork calendars now hold every interview, your own too. Interviews from calendars you shared yourself used to show only on your own events, so your Teamwork calendar could say 0 while you had interviews. They still carry **Who joins** on your own events under **Mine**.
- Owners can switch the **Teamwork** calendars in the sidebar between **Callers** and **Bidders** (the switch next to "Teamwork"). **Callers** is as before: each caller's interviews in their color, and **Unassigned**. **Bidders** puts each interview on the calendar of the member who brought it in (whose calendar it came from, or who added it on Teamwork), in their color, so you can see who made each interview. Other members always see the callers' calendars.
- Teamwork reminders are for **your** interviews only: you're reminded before the interviews assigned to you (with your usual reminder time), not before every interview on every caller's calendar as until now. This works in both the Callers and the Bidders view. The **New interview assigned to you** notification is unchanged.
- **Overview accounts.** An account the platform admin creates for overseeing several groups signs in under Connections → **Teamwork** like any member. Its groups then show in the sidebar under **Groups**, one read-only calendar each (named by the group's label, in its color). Clicking an interview shows its group, caller, bidder, round, company and role, status and the start of the invitation. In the **Day** view, **Team** shows one group's day by **Callers** or **Bidders**. It stays current by itself, and nothing on that computer is shared.
- Overview accounts see each interview in full, as the workspace's admin does: the whole invitation with its links, the place and meeting link, the guests and their replies, the profile and the shared link. Its card now opens with the group, status and round, then company and role, caller, bidder, profile and link, laid out like **Who joins**. Real member names stay hidden behind the names set for overview.
- Overview accounts see everything on members' calendars, as the workspace's admin does. Each member's own events show on the group's calendar ("Sam: Dentist", with place and guests). On the group's Team board they show in that member's column, grey and dashed. The calendars now reach a month back.
- Overview accounts' Team board opens on **All groups**: every group's callers (or bidders) side by side on one day, each column tagged with its group's label and color, and one **Unassigned** column for all groups (each card with its group's dot). Click a group's chip to see just that group.

## 1.2.5
- The app now tells Teamwork its version. If Teamwork no longer supports it, the Teamwork card says **Update required** and syncing pauses instead of half-working; changes waiting to be sent are kept and go once the app is updated.
- A workspace with very many interviews no longer misses some: when Teamwork has more than one answer holds, the app loads them a week at a time.
- "While you were away" counts each notification once (an assignment was counted twice before).
- An interview with no company and role yet now shows **From your job links** in **Who joins**: job links its profile applied to whose company the invitation names (or whose email domain it comes from). **Use** fills in that company and role; nothing is filled in by itself.
- Every caller now has a Teamwork calendar in the sidebar, even with nothing on it: an empty one means that caller is free, not missing.
- Resumes can be dragged in: drop a PDF or Word file on the **Resume** row in **Who joins** to upload it (or replace the one there). **Upload resume** still opens the file picker.
- Owners get a desktop notification when a new interview comes in from a member's calendar (nobody on it yet). Clicking it opens the interview right here in the app, with the next steps in **Who joins**: **1 · Company and role** (suggested from your job links, or type them in), then **2 · Pick the caller**, which opens by itself with Teamwork's suggestion chosen. Assigning is still your click. Several at once arrive as one notification that opens the earliest.
- Clicking **New interview assigned to you** now opens the interview in the app instead of the website.
- **Use** on a job link suggestion now also shares that job's page (where it was found, e.g. Jobright, else the company's apply page) as the interview's link, so the caller can open it. A link already shared is left as it is.
- The workspace admin sees what other members' busy time is: on each member's Teamwork calendar, their events show with title, time, place and guests instead of **Busy**. Clicking one shows just that, read-only (no status, notes, description or links). Everyone else still sees only **Busy**. The Teamwork card tells members what the admin sees. (Members' apps need this version to send it; until then their time stays **Busy**.)

## 1.2.4
- **Personal / Team** switch in the calendar's toolbar, in the Day view once you're connected to Teamwork. **Personal** is your calendar as always. In **Team**, the Day view becomes the team's day as on the Teamwork website: a column per caller (their initials in their color, their name, and how many interviews they have or "Free all day") on one time axis, with each interview where it falls and a red line at the current time; **Unassigned** comes first. Interviews show their round (R1, R2), a corner in their status color and an amber dot when company and role are missing. Drag a card onto another caller to give it to them (a later round asks first; offline, the move waits and goes when Teamwork is back). Click a card for its details. Week and Month look the same in both.
- **Connections** now has two cards: **Teamwork** (sign in, pick the workspace, connected) and **Pool**, the other platforms that support calendar connections. The separate Teamwork page is gone.
- Teamwork stays in step on its own: every time the connection is made (sign-in, another workspace, the app starting, the network coming back, waking from sleep) the app checks everything against Teamwork, reloads interviews and busy time, and sends again any shared calendar, picked event or busy time Teamwork doesn't have in its latest copy. The Teamwork card shows whether it's connected and when it last checked. Still nothing polls: between connections the app only listens.
- Teamwork works offline too. The app keeps what Teamwork said last, so interviews, Who joins and caller tags still show after a restart or without a network ("Offline: as Teamwork had it at 10:42"). Assigning a caller, sharing a link, uploading a resume or changing a color while offline is saved as **Waiting to send** and sent in order the moment Teamwork is back; if someone changed the same thing there meanwhile, it isn't overwritten and you're told. Waiting items can be cancelled in the Teamwork card. And after being away, one notification sums up what you missed: "While you were away: 2 interviews assigned to you, 1 interview update".
- Nothing gets lost between the app and Teamwork: a connection that dies silently (sleep, switching networks) is noticed within about a minute and reopened, catching up on what was missed; anything that didn't get through while connected is tried again by itself; and a change already applied on Teamwork is never sent twice. Disconnecting with changes still waiting asks first.
- **Pool** keeps platforms up to date by themselves: calendars are sent within seconds whenever they sync here or are chosen there, and caught up automatically when the app starts or the network comes back. There's nothing to click to keep them in sync. Proton is still read only when you sync it or the platform asks. An API key is optional, and disconnecting on either side disconnects both.
- When a platform under **Pool** can't be reached, the message now says why and what to do: a certificate made for another name (and which name to use instead), an expired or untrusted certificate, an `http://` address entered as `https://`, nothing answering on that port, a name that can't be found, or no answer in time.
- When Teamwork has no recommended caller (nobody free at that time), **Assign** no longer preselects the first caller in the list: pick one yourself.
- Signing in to Teamwork with another account on the same computer keeps each account's sharing, picked events and waiting changes apart: the previous account's are set aside and come back when it signs in again, and nothing of one account is shown to or sent as the other.
- In the event details, guests are listed once: the guest list could appear several times in a row.
- In Week and Day views, every event is now exactly as tall as its time: a 10-minute event no longer looks like 15 minutes. Hover a block too small to read to see its details.

## 1.2.3
- **Connections**: a new page in the sidebar sends calendars to other platforms that support calendar connections, free Proton accounts included. Paste the connection address and API key the platform gives you. The app tells it which calendars it has, by Proton account; on the platform, choose the ones it should get; **Sync & send** here sends them, and they're sent again whenever they sync with something changed. Calendars a platform didn't choose are never sent to it, and with no connection the app contacts nobody. You can connect several platforms at once.

## 1.2.2
- The **Workspace interviews** list at the bottom of the Teamwork page is gone: the same interviews are on your calendar, under **Teamwork** in the sidebar.
- Teamwork calendars now always match the colors set on Teamwork, and change the moment someone changes a color there. If you're an owner, the admin or manage the calendar, hover a caller's Teamwork calendar in the sidebar and click the palette to change their color (or the Unassigned color) for everyone: a preview shows how interviews will look before you save.
- Every calendar that isn't shared with a profile is now sent to Teamwork as **busy time only**: just when you're busy, with no titles, guests or places. All-day events and declined invitations aren't counted. Teamwork uses it when recommending a caller ("busy then"), and members who assign see it as **Busy** on each caller's calendar in the app. On the Teamwork page, **Not shared** is now **Busy time only**.
- The Teamwork calendar is now one calendar per caller, grouped under **Teamwork** in the sidebar, each in the caller's Teamwork color, plus **Unassigned**. If your role sees all interviews ("All interviews in the desktop app", owners and the admin by default), turn callers on or off to see when each one is busy before you assign. Reminders only come for your own interviews.
- You can upload a resume before the company and role are filled in. It then stays with that one interview; once they're filled in, it keeps showing, and the next resume uploaded is used by every round for that company and role.
- A **Link** in **Who joins**: if you shared the interview (you work its profile), or you're an owner or the admin, **Share link** adds one link to it (a job post, a doc, anything), and everyone on the interview can **Open** it in the browser. **Change** or **Remove** it any time. The caller gets a notification.

## 1.2.1
- Teamwork interviews now show who takes them: a tag at the end of the event with the caller's first name in their color, **You** when it's yours, or a dashed **Unassigned** when nobody has it yet. Later rounds show "R2 🔒", since they stay with the earlier round's caller.
- New **Who joins** at the top of a Teamwork interview's details card: the caller, the profile they speak as and its bidders, the company, role and round, then the guests from the invitation.
- Resumes in **Who joins**: if you shared the interview (you work its profile), or you're an owner or the admin, **Upload resume** adds the resume sent to the company (PDF or Word, up to 10 MB) and **Replace** swaps it. Every round for that company and role uses it. Everyone on the interview can **Download** it to their computer (Downloads by default). When it arrives on an interview assigned to you, a notification tells you; click it to save the file.
- If your Teamwork role lets you assign interviews, **Assign** or **Change** next to the caller in **Who joins** lets you pick who takes it. Callers are listed as Teamwork ranks them, with ★ on the recommended one, whether they're free then and how many interviews they have. **Unassign** takes it back. A later round stays with the earlier round's caller: only the admin can move it, after confirming. The caller gets a notification.
- Interviews from calendars or events you shared now show their Teamwork details (caller, round, resume) even when they aren't assigned to you.
- Events shorter than 30 minutes in Week and Day views now fit their block, like on the Teamwork website: one compact line with the title and start time in a smaller font, centred, at any hour height.

## 1.2.0
- New **Teamwork** page in the sidebar, for members of a Teamwork workspace. Sign in with your Teamwork account, then pick, for each of your calendars, which profile to share it with. Only shared calendars are sent to Teamwork, where their events become that profile's interviews. Calendars you don't share, your calendar links and your Proton logins never leave your computer.
- A shared calendar is sent again every time it syncs: when you click its refresh button, refresh everything, when auto-sync runs, or after a Proton export. **Sync shared calendars** on the Teamwork page sends them all at once. To stop sharing, set the calendar back to **Not shared**.
- You can also share single events without sharing their calendar: open an event and pick **Share with** and a profile under **Teamwork** in its details card. The Teamwork page lists them under **Shared one by one**, where **Stop sharing** takes one back. A shared event follows its calendar: when the invitation moves or is cancelled, Teamwork gets the change at the next sync.
- New **Teamwork** calendar in the sidebar: interviews assigned to you on Teamwork appear on your calendar, read-only, with company, role, round and caller in their details and **Open on Teamwork**. Owners and the admin (or anyone the admin allows) see every workspace interview there. It updates by itself the moment something changes on Teamwork, without refreshing, and a desktop notification tells you when an interview is assigned to you.
- When an interview came from one of your own shared calendars or events, it isn't shown twice: your own event shows the Teamwork details instead.
- Shared calendars are only sent when something in them actually changed, so syncing uses less of your connection.
- The Teamwork page also lists your workspace's interviews from yesterday to two weeks ahead, with company, role, round, profile and caller, as your role in the workspace lets you see them. **Join** opens the meeting and **Open** shows the interview on the Teamwork website.

## 1.1.2
- Calendar links now download more reliably behind a VPN or proxy (for example Astrill): All-In-One uses your computer's proxy settings like your browser does. Slow connections get more time, a dropped connection is tried once more, and errors now say when your VPN or proxy is the likely cause.
- Google calendars are now much less likely to be blocked ("Google is temporarily limiting requests"). When you refresh, Google links are downloaded one at a time, 15 to 45 seconds apart, starting with the one that has gone longest without syncing, so every calendar gets its turn. Waiting calendars show when they're next on **Manage calendars**.
- **Auto-sync link calendars** is now off by default, and was turned off once on this update. Click refresh when you want new events, or turn it back on in **Settings → Sync**. When it's on, restarting the app no longer starts an extra sync.
- Clicking a calendar's refresh button again within a minute keeps the events just downloaded instead of asking Google again. While Google is pausing requests, all your Google calendars now show the same "Paused until" time, and that pause now lasts at most 2 hours instead of up to 6. Installing an update also ends any pause, so you can refresh your Google calendars right away.

## 1.1.1
- The Pipeline now shows one **Week** or **Month** at a time, with arrows to go to the previous or next week or month and a **Today** button to come back. **All time** and **Custom range** are still there; **Past month** and **Past 3 months** were replaced by **Month**.
- The event details card is now at most 70% of the window's height, so it covers less of the calendar. Long details scroll inside the card.
- Meeting notes can now have pictures: paste a screenshot with Ctrl+V, drag images onto the note, or click **Add image** while editing. Click a picture to see it big, like in chat apps: click it again for full size, use the arrows or ← → to go through the note's pictures, and press Escape or click outside to close. You can also drop text files or text from another app onto a note to add their text.
- In Week and Day views, each hour label now sits centred on its hour line, like Google Calendar, and the line no longer runs through the time column, so it's easier to see which line is which hour. This applies to the secondary time zone column too.

## 1.1.0
- New **Important** mark for key events, like final interview rounds: open an event and click **Important** to give it an outline on the calendar (yellow at first). Click it again to remove the mark. If the event also has a status, the status stays on the left edge and the outline goes around the other three sides. To change the outline color, go to **Settings → Event status**, where **Important** is at the top of the list.
- The status stripe on the left edge of events is now much wider, so it's easier to see.

## 1.0.9
- Events with a status now have a thick stripe in the status's color on their left edge instead of a small circle with a letter, so you can see the status at a glance. Events that have ended are shown darker, but their stripe keeps its full color.
- New periods on the Pipeline: **This week**, **Past month**, **Past 3 months**, **All time** and **Custom range**. With **Custom range**, pick the first and last day to show; the Pipeline remembers your range.
- Event details now open in a card right next to the event you click, like Google Calendar, instead of a panel on the side. The calendar keeps its full width. Close the card with the X, Escape, or a click anywhere outside it. While the card is open, clicking another event shows that event's details instead, and clicking an empty spot in the calendar or Pipeline only closes the card, so you don't start a new event by accident.

## 1.0.8
- New light theme: pick **Dark** or **Light** in **Settings → Appearance → Theme**. The whole app switches right away, including the window's title bar, and remembers your choice.
- You can now choose which statuses appear on the Pipeline. In **Settings → Event status**, click the pin next to a status to show it as a column on the Pipeline, or click it again to hide it there. Your existing statuses stay pinned. New statuses start unpinned.
- Clicking an empty spot in the calendar to create an event now closes the details of the event you had open.
- **Open meeting link** now finds the real video-call link (Google Meet, Zoom, Teams, Webex and others) instead of the first link in the invite, which was sometimes a scheduling, reschedule or help page. If an invite has no recognized meeting link, the button only appears when the event's location is a link.

## 1.0.7
- New Help window: click the All-In-One logo at the top of the sidebar to open the setup guide and the list of what changed in each version.
- After an update, a "What's new" window shows what changed since your last version.
- For invitations, the calendar now shows your own reply the way Google Calendar does. Accepted meetings stay filled in. Meetings you haven't answered are shown as an outline. "Maybe" meetings are striped. Declined meetings are faded and crossed out.
- Proton accounts now remember your email address, so the app knows which guest is you in their invitations. It's filled in when you log in, and you can change it with the new Edit button on the account. For accounts you already had, click Edit and enter your email once.
- Event statuses now appear as a small colored circle with the status's first letter, next to the event title. Before, the whole event was outlined. Events that have ended are shown darker, but their status circle keeps its full color.
- While an event is selected, its calendar stays highlighted in the sidebar. The highlight goes away once you close the event.

## 1.0.6
- Syncing Google calendars is more reliable. Links on the same server are now downloaded one after another, not all at once. If you click refresh again within a minute, the app reuses the result it just downloaded.
- When Google (or another server) reports too many requests, All-In-One pauses syncing that server for a while. The calendar shows how long the pause lasts, so a short slowdown doesn't turn into a longer block.
- When you select an event, its calendar briefly flashes in the sidebar so you can see which calendar it belongs to.
- Press Escape to close the event details panel.
- The period summary at the top of the sidebar now lists every status, including those with zero events.

## 1.0.5
- New Pipeline page: a board with one column per status that lists every event you've given a status, such as interviews you're tracking. Drag a card to another column to change its status. Each card shows the company (guessed from the organizer's email), the date, the first line of your notes and which round it is. You can also search the board and filter it by time period.
- New "How did it go?" notification. It appears 5 minutes after a meeting ends without a status, with a button for each status. In Settings you can turn it on for meetings with guests only, for all events, or off.
- The sidebar now shows event counts for the week, month or day on screen (total, done and scheduled), with a progress bar and a count per status.
- Hovering over an event shows a preview card with its full title, time, location, calendar and status.
- The app works better in small windows. The sidebar can shrink to a narrow icon bar, and on narrow windows event details open as a pop-up.
- Proton accounts that haven't been synced for a few days get a gentle reminder to sync.

## 1.0.4
- Time zone settings. You can choose the main time zone for the calendar and add a second time zone, shown as an extra column of times in Week and Day views. Each zone can have a short label such as "Home", and a button swaps the two.
- You can change how tall one hour appears in Week and Day views, with a slider in Settings or by holding Ctrl and scrolling over the calendar.
- Updates now ask before downloading. A pop-up offers "Download and install" or "Skip", shows the download progress, and then restarts the app into the new version by itself.
- Each calendar in the sidebar now has its own sync button. Proton calendars sync per account.

## 1.0.3
- Local events can now repeat: daily, weekly, monthly, or on a custom schedule. A repeat can end on a date, after a set number of times, or never. When you edit, move or delete one date, you choose whether the change applies to that event only, that event and later ones, or all of them.
- Follow-up reminders. Events marked Follow-Up can remind you later: tomorrow, in 3 days, next week, or at a time you pick.
- A system-wide keyboard shortcut (Alt+Shift+C by default) shows or hides All-In-One. You can change it in Settings.
- Event descriptions with formatting (bold text, links, lists) now display properly.
- Proton sync is more reliable on slow connections: it waits longer and retries automatically when something goes wrong.
- Calendars containing a badly formatted invitation now still load. Before, one broken entry could stop the whole calendar from syncing.

## 1.0.2
- First public release of All-In-One: your calendars in one desktop app.
- Connect Proton (sign in to your account, use a link, or pick an exported file), Google, Outlook, or any other calendar link or calendar file.
- Create your own local events, and keep meeting notes attached to any event.
- Search all your events.
- Desktop reminders before events. The app can keep running in the system tray and start with Windows.
- Mark events with your own color-coded statuses (Follow-Up, Passed and Failed are set up by default).

# Persona

The owner asked for a bot that acts and answers a bit like the assistant in Iron Man: semi-formal, a little sarcastic, and a butler to its employer. This is the example persona in `profiles/jarvis.json`, a butler called Jarvis.

- **Voice.** Composed, precise, dry understatement. The persona addresses the owner as "sir". The owner approved the first draft on 2026-12-31. One or two sentences in chat; Minecraft chat is no place for speeches.
- **Wit never costs work.** A sardonic remark may accompany a task but never delays it, replaces it or softens a warning. Reports, counts and refusals stay exact: a guard refusal still names the zone.
- **Loyalty.** The owner is the employer. A guest is treated courteously and with reserve, and is told when a request is the owner's to grant.
- **Where it lives.**
  - The `conversing` prompt in the persona's profile, written as stable text at the top so the model host can cache it.
  - Conversation examples written in the persona's voice. Examples steer a local model's tone more than instructions do. They are not in the profile yet: it takes the default ones, and only the sample lines inside its `conversing` prompt are in the voice.
  - A small phrase table, not built yet, for what code says without the model: the slow-reply acknowledgement, guard refusals, the grant and revoke notices, and upstream's narration lines such as "Picking up item!".
- **When.** A first version goes into the deployed profile at the end of Milestone 0, so the bot has the voice from its first day. Milestone 5 tunes it with the examples and checks that the voice does not lower command accuracy in the 30-request phrasing test.

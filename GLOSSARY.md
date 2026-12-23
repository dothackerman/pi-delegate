# Pi delegation

A parent delegates tasks to subagents and receives notices about clarifications and outcomes.

## Language

### Participants and work

**Parent**

The Pi session that receives the user's instructions, delegates work and coordinates its **subagents**.
_Avoid_ “main agent”.

**Subagent**

A Pi session that carries out work for a **parent**. The same **subagent** can take on further work through a **continuation**.
_Avoid_ “child” and “worker”.

**Subagent name**

The stable name that identifies one **subagent** within its **parent**’s session, including across **continuations**. The **parent** can choose it or accept an assigned name.

**Profile**

An optional role that can specify instructions, permitted tools, and model settings for a **subagent**. Several **subagents** can use the same **profile**.
_Avoid_ using “profile” for a **subagent name**.

**Task**

One assignment from a **parent** to a **subagent**. A **task** can stay open while the **subagent** waits for **clarification**.
_Avoid_ using “subagent” to mean a single assignment.

**Task state**

The current condition of a **task**, such as running or waiting for **clarification**. The final state is part of the **outcome**.

**Batch**

One or more **tasks** submitted together in a single **launch**.

**Active branch**

The path through the **parent**’s conversation history that supplies the current context. It can include a **launch** but omit a later **follow-up**.

### Starting work

**Preflight**

The checks that must pass for the whole proposed **batch** before **launch**.

**Launch**

Acceptance of a **batch** for background execution.

**Receipt**

Confirmation of a **batch**’s **launch**, listing the **subagent names** in input order.

### Messages and outcomes

**Follow-up**

A message from a **parent** to one **subagent**. A **follow-up** can provide **steering**, serve as a **clarification reply**, or request a **continuation**.

**Follow-up receipt**

Confirmation that a **follow-up** was accepted for the addressed **subagent**.

**Steering**

A **follow-up** that redirects work on an open **task**.

**Clarification**

A question a **subagent** asks its **parent** before it can finish a **task**.

**Clarification reply**

A **follow-up** in response to an open **clarification**. It continues the same **task**.
_Avoid_ using “answer” for a **clarification reply**.

**Continuation**

A new **task** requested from the same **subagent** after a successful **outcome**, with its conversation history available.

**Resumption**

Returning to an existing conversation after leaving it. Resuming the **parent** alone requests no further work from its **subagents**.

**Cancellation**

A deliberate stop requested by the **parent**. Once confirmed, it closes the **subagent** to further messages.

**Interruption**

An **outcome** when a **task** stops before completion or its completion cannot be confirmed. An interrupted **task** may already have changed files.

**Outcome**

A **task**’s final state, with the **answer** if it succeeded or the reason it ended otherwise. A **continuation** leaves earlier **outcomes** intact.
_Avoid_ using “answer” for the **outcome** as a whole.

**Answer**

The **subagent**’s final response for a successful **task**.

**Notice**

A message to the **parent** about one **outcome** or an open **clarification**. The **parent** can receive several **notices** together.

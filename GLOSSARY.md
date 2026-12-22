# Pi delegation

A parent assigns work to children and collects their results.

## Language

### Participants and work

**Parent**

The Pi session that delegates work and owns the resulting **group**.

**Child**

A Pi session that carries out work for a **parent**. The same **child** can take on further work through a **continuation**.

**Profile**

An optional role description with instructions and permitted tools for a **child**.

**Task**

One assignment from a **parent** to a **child**. A **task** can stay open while the **child** waits for **clarification**.
_Avoid_ using “child” to mean a single assignment.

**Group**

The ordered set of one or more **tasks** accepted in a single **launch**.

### Starting work

**Preflight**

The checks that must pass for the whole proposed **group** before **launch**.

**Launch**

Acceptance of a **group** for background execution.

**Receipt**

The **parent**’s confirmation of **launch**, identifying the **group** and its **children** in input order.

**Handle**

A reference the **parent** uses to address one **group** or **child**. Two **children** with the same **profile** have distinct handles.

**Child name**

The stable **handle** of one **child** within its **parent**'s session. The **parent** can choose a name or accept an automatically assigned one.

### Messages and outcomes

**Follow-up**

A message from a **parent** to a particular **child**. It can steer ongoing work, answer a **clarification** or initiate a **continuation**.

**Steering**

A **follow-up** that redirects work on an open **task**.

**Clarification**

A question a **child** needs answered before it can finish a **task**.

**Continuation**

Further work requested from the same **child** after a successful **task**, with its conversation history available.

**Resumption**

Returning to an existing conversation after leaving it. Resuming the **parent** alone requests no further work from its **children**.

**Cancellation**

A deliberate stop requested by the **parent**. Once confirmed, it closes the **child** to further messages.

**Interruption**

The loss of a reliable outcome for unfinished work. An interrupted **task** may already have changed files.

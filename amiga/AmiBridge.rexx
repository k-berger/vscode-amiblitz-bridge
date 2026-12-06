/* AmiBridge.rexx - minimal serial agent for the "AmiBlitz Bridge" VS Code extension
 *
 * Usage:  rx AmiBridge.rexx [device]        (default device: SER:)
 *
 * Protocol (one line per message, fields separated by TAB, lines end with LF):
 *   host  -> amiga : AB!<id> TAB <verb> TAB <arg1> TAB <arg2> ...
 *   amiga -> host  : AB!<id> TAB <kind> TAB <data>
 *
 * Verbs:
 *   PING                              -> PONG <version>
 *   EXEC <command> <args> <dir> <stack>
 *                                     -> OUT <line> ... , then END <rc>
 *        runs: <command> >T:file <args>   in directory <dir> (optional)
 *   QUIT                              -> BYE, agent exits
 * Lines without the "AB!" prefix are ignored (line noise, echoes).
 */
OPTIONS RESULTS
SIGNAL ON BREAK_C
SIGNAL ON HALT

VERSION = '0.1'
PFX = 'AB!'
TAB = '09'x
TMP = 'T:AmiBridge.out'

PARSE ARG dev
dev = Strip(dev)
IF dev = '' THEN dev = 'SER:'

IF ~Open('ser', dev, 'R') THEN DO
   SAY 'AmiBridge: cannot open' dev
   EXIT 10
END

SAY 'AmiBridge' VERSION 'listening on' dev
CALL Send 0, 'HELLO', VERSION

DO FOREVER
   line = ReadLn('ser')
   line = Strip(line, 'T', '0d'x)
   p = Pos(PFX, line)
   IF p = 0 THEN ITERATE
   line = SubStr(line, p + Length(PFX))
   PARSE VAR line id (TAB) verb (TAB) a1 (TAB) a2 (TAB) a3 (TAB) a4
   verb = Upper(Strip(verb))

   SELECT
      WHEN verb = 'PING' THEN CALL Send id, 'PONG', VERSION
      WHEN verb = 'EXEC' THEN CALL DoExec id, a1, a2, a3, a4
      WHEN verb = 'QUIT' THEN DO
         CALL Send id, 'BYE', ''
         LEAVE
      END
      OTHERWISE CALL Send id, 'ERR', 'unknown verb' verb
   END
END

CALL Close('ser')
EXIT 0

/* ---------------------------------------------------------------- */

Send: PROCEDURE EXPOSE PFX TAB
   PARSE ARG id, kind, data
   CALL WriteLn('ser', PFX || id || TAB || kind || TAB || data)
   RETURN

DoExec: PROCEDURE EXPOSE PFX TAB TMP
   PARSE ARG id, cmd, args, dir, stack
   olddir = ''
   IF dir ~= '' THEN DO
      olddir = Pragma('D', dir)
      IF olddir = '' THEN DO
         CALL Send id, 'OUT', 'AmiBridge: cannot change directory to' dir
         CALL Send id, 'END', 20
         RETURN
      END
   END
   IF stack ~= '' THEN CALL Pragma('S', stack)

   /* AmigaDOS redirection must follow the command name directly */
   ADDRESS COMMAND '"' || cmd || '" >' || TMP || ' ' || args
   rc0 = RC

   IF olddir ~= '' THEN CALL Pragma('D', olddir)

   IF Open('out', TMP, 'R') THEN DO
      DO WHILE ~Eof('out')
         l = ReadLn('out')
         IF Eof('out') & l = '' THEN LEAVE
         CALL Send id, 'OUT', l
      END
      CALL Close('out')
      ADDRESS COMMAND 'Delete >NIL: ' || TMP || ' QUIET'
   END
   CALL Send id, 'END', rc0
   RETURN

BREAK_C:
HALT:
   CALL Close('ser')
   SAY 'AmiBridge stopped.'
   EXIT 0

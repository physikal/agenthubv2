import React, { useEffect, useState } from "react";
import { Box, Text, useInput, useStdin } from "ink";
import TextInput from "ink-text-input";

export const ExitAfter: React.FC<{ exit: () => void; ms?: number }> = ({ exit, ms = 300 }) => {
  useEffect(() => {
    const t = setTimeout(() => exit(), ms);
    return () => clearTimeout(t);
  }, [exit, ms]);
  return null;
};

// Final-screen exit: wait for a keypress so the admin password + URL stay on
// screen until the operator is ready. When stdin can't be put in raw mode
// (no keypress is capturable), don't strand the operator at a prompt that can
// never resolve — exit promptly instead. A safety-net timeout backstops both
// paths so the process can never hang forever.
export const WaitForKey: React.FC<{ exit: () => void }> = ({ exit }) => {
  const { isRawModeSupported } = useStdin();
  useInput(() => exit(), { isActive: isRawModeSupported });
  useEffect(() => {
    const t = setTimeout(() => exit(), isRawModeSupported ? 600_000 : 300);
    return () => clearTimeout(t);
  }, [exit, isRawModeSupported]);
  return (
    <Box marginTop={1}>
      <Text dimColor>
        {isRawModeSupported ? "Press any key to finish." : "Finishing…"}
      </Text>
    </Box>
  );
};

export const PromptStep: React.FC<{
  prompt: string;
  initial: string;
  mask?: boolean;
  onSubmit: (value: string) => void;
}> = ({ prompt, initial, mask, onSubmit }) => {
  const [value, setValue] = useState(initial);
  return (
    <Box flexDirection="column" padding={1}>
      <Text>{prompt}</Text>
      <Box>
        <Text color="cyan">{"> "}</Text>
        <TextInput value={value} onChange={setValue} onSubmit={onSubmit} {...(mask ? { mask: "•" } : {})} />
      </Box>
    </Box>
  );
};

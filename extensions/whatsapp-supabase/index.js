const { createClient } = require('@supabase/supabase-js');
const fs = require('fs').promises;
const path = require('path');


exports.register = function (api) {
  console.log('🔌 Registering Supabase plugin...');

  const pluginConfig = api.config?.plugins?.entries?.['whatsapp-supabase']?.config;

  const supabaseUrl = pluginConfig?.supabaseUrl;
  const supabaseKey = pluginConfig?.supabaseKey;

  if (!supabaseUrl || !supabaseKey) {
    console.error(' Missing Supabase config!');
    return;
  }

  const supabase = createClient(supabaseUrl, supabaseKey);

  console.log(' Supabase plugin loaded!');



  // Helper to clean message text
  function cleanMessageText(text) {
    if (!text) return '';
    text = text.replace(/\[.*?\d{4}-\d{2}-\d{2}.*?\]/g, '');
    text = text.replace(/\[message_id:.*?\]/g, '');
    text = text.replace(/System:.*?connected\.\s*/g, '');
    return text.trim();
  }

  // ===========================================
  // EVENT 1: Save Incoming Message
  // ===========================================
  api.on('message_received', async (event, context) => {
    const phoneNumber = context.channelId === 'whatsapp'
      ? (event.from || 'whatsapp-user')
      : 'webchat-user';

    const messageText = event.content || event.text || '';
    const sessionKey = context.sessionKey || 'unknown';

    await supabase.from('messages').insert({
      session_key: sessionKey,
      phone_number: phoneNumber,
      message_text: messageText,
      direction: 'incoming'
    });

    console.log(' Incoming message saved');
  });

  // ===========================================
  // EVENT 2: Load Memory from Database
  // ===========================================
  api.on('before_agent_start', async (event, context) => {
    const sessionKey = context.sessionKey || 'unknown';

    const { data } = await supabase
      .from('memories')
      .select('long_term_memory')
      .eq('session_key', sessionKey)
      .single();

    if (data?.long_term_memory) {
      event.systemPrompt =
        data.long_term_memory + '\n\n' + event.systemPrompt;

      console.log('Loaded shared memory');
    }
    // agr data shared memory nahi mila , to openclaw ke default memory ko use karega , joki event.systemPrompt me hota hai 
    
  });


  // ===========================================
  // EVENT 3: Save Everything After AI Responds
  // ===========================================
  api.on('agent_end', async (event, context) => {
    const sessionKey = context.sessionKey || 'unknown';
    const phoneNumber = context.channelId === 'whatsapp'
      ? (context.from || 'whatsapp-user')
      : 'webchat-user';

    // Extract clean user message
    let userMessage = '';
    if (event.messages?.length > 0) {
      const userMsgs = event.messages.filter(m => m.role === 'user');
      if (userMsgs.length > 0) {
        const lastMsg = userMsgs[userMsgs.length - 1];
        const rawText = lastMsg.content
          ?.filter(c => c.type === 'text')
          .map(c => c.text)
          .join(' ') || '';
        userMessage = cleanMessageText(rawText);
      }
    }

    // Extract bot response
    let botResponse = '';
    if (event.messages?.length > 0) {
      const botMsgs = event.messages.filter(m => m.role === 'assistant');
      if (botMsgs.length > 0) {
        const lastMsg = botMsgs[botMsgs.length - 1];
        botResponse = lastMsg.content
          ?.filter(c => c.type === 'text')
          .map(c => c.text)
          .join(' ') || '';
      }
    }

    // 1. Save conversation
    await supabase.from('conversations').insert({
      session_key: sessionKey,
      phone_number: phoneNumber,
      user_message: userMessage,
      bot_response: botResponse,
      tools_used: []
    });
    console.log(' Conversation saved');

    // 2. Save outgoing message
    if (botResponse) {
      await supabase.from('messages').insert({
        session_key: sessionKey,
        phone_number: phoneNumber,
        message_text: botResponse,
        direction: 'outgoing'
      });
      console.log(' Outgoing message saved');
    }

    // 3. Sync MEMORY.md
    let lastMemoryContent = '';
    try {
      const workspacePath = context.workspaceDir ||
        path.join(process.env.USERPROFILE, '.openclaw', 'workspace');

      const memoryPath = path.join(workspacePath, 'MEMORY.md');

      const memoryContent = await fs.readFile(memoryPath, 'utf-8');

      // sync only if changed
      if (memoryContent !== lastMemoryContent) {

        await supabase.from('memories').upsert({
          session_key: context.sessionKey,
          long_term_memory: memoryContent
        }, {
          onConflict: 'session_key'
        });

        lastMemoryContent = memoryContent;

        console.log(' MEMORY.md synced');
      } else {
        console.log(' Skipped (no change)');
      }

    } catch (err) {
      console.log(' MEMORY.md not found');
    }


  });

};
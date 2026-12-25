import type { Hunt } from "../lib/challenge-types";

/**
 * The scavenger hunt over the logs. Each answer is stored as a hash, made with
 * `bun run challenge "the answer"`. Points are counted from this list on both
 * the page and the server, so there is nothing else to keep in step.
 */
export const hunt: Hunt = {
  storagePrefix: "patchbay-hunt",
  intro: [
    "Every answer is sitting in the raw logs, so nothing here needs guessing. The answers are in this page as SHA-256 hashes, and cracking them counts too. Your progress stays in this browser.",
    "The search box above is fine for a warmup. For the hard ones, [download the logs](/dataset) and use your own tools.",
  ],
  cleared: "⚑ ALL CHALLENGES CLEARED. The imaginary NOC salutes you.",
  waves: [
    {
      n: 1,
      built: "Sun May 19, 7:00 PM ET (23:00 UTC)",
      challenges: [
        {
          id: "c1",
          points: 10,
          tier: "easy",
          prompt: "Every line names the firewall that wrote it. What is its devname?",
          hint: "Run any search and read one line.",
          hashes: [
            "9bf56060ccb65cdf0f8cca1b1af6949881cad6591d958caa06a8d8cc009ec779"
          ]
        },
        {
          id: "c2",
          points: 10,
          tier: "easy",
          prompt: "What name did the wireless network go by?",
          hint: "ssid=",
          hashes: [
            "e22db1b9ee3ca85a44aa82bdf7d4bd08a1fe38afa1ed6a2b38b06ab06d8f2cad"
          ]
        },
        {
          id: "c3",
          points: 10,
          tier: "easy",
          prompt: "Somebody tried to log in to the firewall with a kitchen appliance for a user name. Which one?",
          hint: "status=\"failed\"",
          hashes: [
            "b84b0faf393e0c0ca2f76a6095fad0d7e7a0a127b5e9cd5c43b0727d7fef6c19"
          ]
        },
        {
          id: "c4",
          points: 25,
          tier: "medium",
          prompt: "How long does this network lend out an address, in seconds?",
          hint: "Look at a line with dhcp_msg=\"Ack\".",
          hashes: [
            "70db42172addfe80a41f4fc7526dd45c9daee7b94b87905505f690e5d52d3c1d"
          ]
        },
        {
          id: "c5",
          points: 25,
          tier: "medium",
          prompt: "Something outside threw a flood of packets at one port. Which port?",
          hint: "subtype=\"anomaly\"",
          hashes: [
            "1483099c89000a68c3d88446a6a7669b765f09900cbfb0898ccd784b2a6bfe2d"
          ]
        },
        {
          id: "c6",
          points: 25,
          tier: "medium",
          prompt: "One device asked a name server a question with no address in the answer. What name did it ask about?",
          hint: "qtype=\"TXT\"",
          hashes: [
            "2791ace1a990c91faae34f838c0c4255818a584229b0283869f9b48b6b862af5"
          ]
        }
      ]
    },
    {
      n: 2,
      opensAfterWave: 1,
      banners: {
        c7: {
          title: "Wave 2 · bring your own tools",
          tone: "cyan",
          text: [
            "These two are easier with the files on your own machine. Take them from [the dataset page](/dataset)."
          ]
        }
      },
      challenges: [
        {
          id: "c7",
          points: 50,
          tier: "hard",
          prompt: "Which access point had the most different devices join it? Give its name.",
          hint: "Count different stamac= values for each ap= on client-authentication lines, or read the front page closely.",
          hashes: [
            "b718f1354f7247312eca086d9a024afe5fa717ddea5adeddd6f12bcf945b2e8c"
          ]
        },
        {
          id: "c8",
          points: 50,
          tier: "hard",
          prompt: "Add up count= on the anomaly line and xid= on the TXT question. What do you get?",
          hint: "Two searches and some arithmetic.",
          hashes: [
            "5f60288fa383ac8cbd2f3a3348f0d112f84e3ef3cd5182ef0379dfe515b2b13f"
          ]
        }
      ]
    }
  ],
};

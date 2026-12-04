package jp.komorebi.casino;

import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;

import jp.komorebi.ws.GameSocketHandler;
import jp.komorebi.ws.MessageHandler;
import jp.komorebi.ws.PlayerSession;

/**
 * {"type":"jp","add":30} … スロットを回したぶんの積み立て（賭け金の3%）。新しい額をみんなに配る。
 * 賭けた分が消えないように、大きい額も短い間隔の分も捨てない（v0.82.1。前は 30,000 をこえる分と、0.3秒以内の2回目を捨てていた）。
 * 送りすぎは、1人のメッセージぜんぶの制限（PlayerSession.allow）で止まる。
 * 2^53 をこえる額は {"type":"jp","as":"数字の文字列"} で来る（v0.89.1）
 */
@Component
public class JackpotHandler implements MessageHandler {

    private final JackpotService jackpot;

    public JackpotHandler(JackpotService jackpot) {
        this.jackpot = jackpot;
    }

    @Override
    public String type() {
        return "jp";
    }

    @Override
    public void handle(PlayerSession from, JsonNode msg, GameSocketHandler hub) {
        // とても大きい額は数字の文字列 "as" で来る（v0.89.1・60けたまで）。なければ今までどおり "add"
        String as = msg.path("as").asText("");
        java.math.BigInteger pot;
        if (as.matches("[1-9][0-9]{0,59}")) pot = jackpot.add(new java.math.BigInteger(as));
        else {
            long add = msg.path("add").asLong(0);
            if (add <= 0) return;
            pot = jackpot.add(add);
        }
        var o = hub.json().createObjectNode().put("type", "jp");
        JackpotService.put(o, "pot", "ps", pot);
        hub.broadcast(o, null);
    }
}
